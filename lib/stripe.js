import Stripe from "stripe";
import { toObjectId, col } from "../src/config/db.js";
import { markOrderPaid } from "./paymentProvider.js";

/**
 * Stripe Checkout + webhook signature verification (CONTRACT §6.1).
 *
 * Pattern: a Checkout Session with an inline `price_data` line item, hosted
 * checkout redirect on the client, raw-body webhook verification, and the
 * authenticated `POST /payments/checkout-verify` endpoint. Payment state only
 * changes after server-side verification with Stripe.
 */

let client = null;
export function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  if (!client) client = new Stripe(key);
  return client;
}

export function stripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

/**
 * Create a Checkout Session for an order. Amount and currency come from the DB
 * order — never from the client (BINV-002).
 */
export async function createStripeCheckout({ order, title, image }) {
  const stripe = getStripe();
  if (!stripe) return { error: "NOT_CONFIGURED" };

  const clientUrl = (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");
  const amount = Math.round(Number(order.amount) * 100);

  // Stripe image URLs must be public https links (never localhost).
  let productImage = "";
  if (image) {
    try {
      const resolved = new URL(image, `${clientUrl}/`).toString();
      if (resolved.startsWith("https://")) productImage = resolved;
    } catch {
      productImage = "";
    }
  }

  const buyerEmail = order.buyerEmail || undefined;

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "bdt",
          unit_amount: amount,
          product_data: {
            name: (title || "Bechedaw marketplace item").slice(0, 120),
            ...(productImage ? { images: [productImage] } : {}),
          },
        },
      },
    ],
    ...(buyerEmail ? { customer_email: buyerEmail } : {}),
    client_reference_id: String(order._id),
    metadata: {
      userId: String(order.buyerId),
      buyerId: String(order.buyerId),
      orderId: String(order._id),
      sellerId: String(order.sellerId),
      listingId: order.listingId ? String(order.listingId) : "",
      buyerEmail: String(order.buyerEmail || ""),
    },
    success_url: `${clientUrl}/checkout/success?orderId=${order._id}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${clientUrl}/checkout/cancel?orderId=${order._id}`,
    integration_identifier: process.env.INTEGRATION_IDENTIFIER || "ph0011",
  });

  return { redirectUrl: session.url, sessionId: session.id, session };
}

/** Retrieve a Checkout Session from Stripe by id. */
export async function retrieveCheckoutSession(sessionId) {
  const stripe = getStripe();
  if (!stripe) return { error: "NOT_CONFIGURED" };
  return stripe.checkout.sessions.retrieve(sessionId);
}

/** Persist the Stripe verification metadata onto the existing payment row. */
async function updatePaymentStripeFields(orderId, session) {
  const _id = toObjectId(orderId);
  if (!_id) return;
  await col("payments").updateOne(
    { orderId: _id },
    {
      $set: {
        sessionId: session.id,
        sessionStatus: session.status,
        payment_status: session.payment_status,
        customer_email: session.customer_details?.email || session.customer_email || "",
        userId: String(session.metadata?.userId || session.metadata?.buyerId || ""),
        payment_date: new Date(),
        payment_intent: session.payment_intent || "",
      },
      $addToSet: { sessionIds: session.id },
    }
  );
}

/**
 * Webhook handler — mounted with `express.raw()` BEFORE `express.json()`.
 * A duplicate event is an idempotent no-op (BINV-006).
 */
export async function handleStripeWebhook(req, res) {
  const stripe = getStripe();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripe || !secret) {
    res.status(503).json({ code: "NOT_CONFIGURED", message: "Stripe webhook is not configured." });
    return null;
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      req.headers["stripe-signature"],
      secret
    );
  } catch (error) {
    console.warn("[bechedaw] invalid stripe signature:", error?.message ?? error);
    res.status(400).json({ code: "VALIDATION", message: "Invalid webhook signature." });
    return null;
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    if (session.payment_status === "paid") {
      const orderId = session.metadata?.orderId || session.client_reference_id;
      if (orderId) {
        await markOrderPaid({
          orderId,
          transactionId: String(session.payment_intent || session.id),
          amount: Number(session.amount_total || 0) / 100,
          method: "stripe",
          gatewayResponse: {
            id: session.id,
            status: session.status,
            payment_status: session.payment_status,
          },
        });
        await updatePaymentStripeFields(orderId, session);
      }
    }
  }

  return { received: true };
}

/** Look up the payment row for an order. */
export async function findPaymentByOrder(orderId) {
  const _id = toObjectId(orderId);
  if (!_id) return null;
  return col("payments").findOne({ orderId: _id });
}
