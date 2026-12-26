import { col, toObjectId } from "./mongo.js";
import { notify } from "./notify.js";

/**
 * Unified payment provider adapter (CONTRACT §6.1).
 *
 * The rest of the app never branches on the provider: it calls
 * `beginCheckout()` and `markOrderPaid()`. `PAYMENT_PROVIDER=stripe|sslcommerz`
 * decides which gateway `beginCheckout()` delegates to.
 */

export function activeProvider() {
  return (process.env.PAYMENT_PROVIDER || "stripe").toLowerCase() === "sslcommerz"
    ? "sslcommerz"
    : "stripe";
}

/**
 * Start a checkout for an order and return `{ provider, redirectUrl }`.
 * The amount always comes from the DB order (BINV-002).
 */
export async function beginCheckout({ order }) {
  const title = order.listingSnapshot?.title || "Bechedaw marketplace item";
  const image = order.listingSnapshot?.image || "";
  const provider = activeProvider();

  if (provider === "sslcommerz") {
    const { createSslcommerzPayment } = await import("./sslcommerz.js");
    const result = await createSslcommerzPayment({ order, title });
    return { provider, ...result };
  }

  const { createStripeCheckout } = await import("./stripe.js");
  const result = await createStripeCheckout({ order, title, image });
  return { provider, ...result };
}

/**
 * The single idempotent "money arrived" write, shared by the Stripe webhook,
 * the Stripe confirm route and the SSLCommerz callbacks (BINV-006).
 *
 * A second call for an already-paid order is a no-op.
 */
export async function markOrderPaid({
  orderId,
  transactionId,
  amount,
  method,
  gatewayResponse = {},
}) {
  const _id = toObjectId(orderId);
  if (!_id) return { error: "INVALID_ID" };

  const orders = col("orders");
  const payments = col("payments");

  const order = await orders.findOne({ _id });
  if (!order) return { error: "INVALID_ID" };

  const existing = await payments.findOne({ orderId: _id });
  if (existing?.status === "paid") {
    return { ok: true, alreadyPaid: true, order };
  }

  const now = new Date();
  const doc = {
    orderId: _id,
    buyerId: order.buyerId,
    sellerId: order.sellerId,
    userId: String(order.buyerId),
    customer_email: order.buyerEmail || "",
    payment_date: now,
    transactionId: String(transactionId || `txn_${order._id}_${now.getTime()}`),
    amount: Number(amount) > 0 ? Number(amount) : Number(order.amount),
    currency: "BDT",
    method: method || activeProvider(),
    status: "paid",
    gatewayResponse,
    paidAt: existing?.paidAt ?? now,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  try {
    await payments.updateOne({ orderId: _id }, { $set: doc }, { upsert: true });
  } catch (error) {
    // A concurrent duplicate callback hit the unique index — treat as success.
    if (error?.code === 11000) return { ok: true, alreadyPaid: true, order };
    throw error;
  }

  const nextStatus = ["pending"].includes(order.status) ? "confirmed" : order.status;
  await orders.updateOne(
    { _id },
    {
      $set: { paymentStatus: "paid", status: nextStatus, updatedAt: now },
      $push: {
        timeline: { status: "paid", note: `Payment received via ${doc.method}.`, at: now },
      },
    }
  );

  // Notify both sides (best-effort).
  await Promise.all([
    notify({
      userId: order.buyerId,
      type: "payment_success",
      title: "Payment successful",
      message: `Your payment of BDT ${doc.amount.toLocaleString("en-US")} was confirmed. The seller has been notified.`,
      link: `/dashboard/user/orders/${order._id}`,
      email: order.buyerEmail,
    }),
    notify({
      userId: order.sellerId,
      type: "order_status",
      title: "Order paid — ready to ship",
      message: `Order ${String(order._id).slice(-8)} is paid and confirmed. Please prepare the shipment.`,
      link: `/dashboard/seller/sales`,
      email: order.sellerEmail,
    }),
  ]);

  return { ok: true, alreadyPaid: false, order: { ...order, paymentStatus: "paid", status: nextStatus } };
}
