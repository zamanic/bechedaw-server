import Stripe from "stripe";
import { col, toObjectId } from "./mongo.js";
import { markOrderPaid } from "./paymentProvider.js";

/**
 * Stripe Checkout + webhook signature verification (CONTRACT §6.1).
 *
 * Pattern follows `stripe-sample-code/`: a Checkout Session with an inline
 * `price_data` line item, a 303 redirect on the client, and raw-body webhook
 * verification. The webhook is the only unattended writer of `paid` state.
 */

let client = null;
function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  if (!client) client = new Stripe(key);
  return client;
}

export function stripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

/**
 * Create a Checkout Session for an order. Amount comes from the DB — never
 * from the client (BINV-002).
 */
export async function createStripeCheckout({ order, title, image }) {
  const stripe = getStripe();
  if (!stripe) return { error: "NOT_CONFIGURED" };

  const clientUrl = (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");
  const amount = Math.round(Number(order.amount) * 100);

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "bdt",
          unit_amount: amount,
          product_data: {
            name: title.slice(0, 120),
            ...(image ? { images: [image] } : {}),
          },
        },
      },
    ],
    client_reference_id: String(order._id),
    metadata: {
      orderId: String(order._id),
      buyerId: String(order.buyerId),
      sellerId: String(order.sellerId),
    },
    success_url: `${clientUrl}/checkout/success?orderId=${order._id}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${clientUrl}/checkout/cancel?orderId=${order._id}`,
    integration_identifier: process.env.INTEGRATION_IDENTIFIER || "bechedaw_web_001",
  });

  return { redirectUrl: session.url, sessionId: session.id };
}

/** Verify a Stripe session server-side and mark the order paid (idempotent). */
export async function confirmStripeSession({ sessionId, userId }) {
  const stripe = getStripe();
  if (!stripe) return { error: "NOT_CONFIGURED" };

  const session = await stripe.checkout.sessions.retrieve(sessionId);
  const orderId = session.metadata?.orderId || session.client_reference_id;
  if (!orderId) return { error: "VALIDATION" };

  // Ownership: the session must belong to this buyer.
  if (session.metadata?.buyerId && String(session.metadata.buyerId) !== String(userId)) {
    return { error: "FORBIDDEN" };
  }

  if (session.payment_status !== "paid") {
    return { ok: false, pending: true };
  }

  return markOrderPaid({
    orderId,
    transactionId: String(session.payment_intent || session.id),
    amount: Number(session.amount_total || 0) / 100,
    method: "stripe",
    gatewayResponse: { id: session.id, payment_status: session.payment_status },
  });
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
    const orderId = session.metadata?.orderId || session.client_reference_id;
    if (orderId && session.payment_status === "paid") {
      await markOrderPaid({
        orderId,
        transactionId: String(session.payment_intent || session.id),
        amount: Number(session.amount_total || 0) / 100,
        method: "stripe",
        gatewayResponse: { id: session.id, payment_status: session.payment_status },
      });
    }
  }

  return { received: true };
}

/** Look up the payment row for an order (used by the success page). */
export async function findPaymentByOrder(orderId) {
  const _id = toObjectId(orderId);
  if (!_id) return null;
  return col("payments").findOne({ orderId: _id });
}
