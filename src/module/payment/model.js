import { col, toObjectId } from "../../config/db.js";
import { markOrderPaid } from "../../../lib/paymentProvider.js";

/** Payment & related order/receipt database operations. */

export function findOrderByObjectId(_id) {
  return col("orders").findOne({ _id });
}

export function findBuyerOrder(orderIdStr, buyerId) {
  const _id = toObjectId(orderIdStr);
  if (!_id) return Promise.resolve(null);
  return col("orders").findOne({ _id, buyerId });
}

export function findPaymentByOrderId(orderObjectId) {
  return col("payments").findOne({ orderId: orderObjectId });
}

export function findPaymentBySessionId(sessionId) {
  return col("payments").findOne({ $or: [{ sessionId: String(sessionId) }, { sessionIds: String(sessionId) }] });
}

/**
 * Create or update the existing pending payment record for an order with its
 * Checkout Session ID — never insert a second payment document per order.
 */
export async function upsertPendingCheckoutPayment({ order, provider, sessionId }) {
  const now = new Date();
  try {
    await col("payments").updateOne(
      { orderId: order._id },
      {
        $set: {
          orderId: order._id,
          buyerId: order.buyerId,
          sellerId: order.sellerId,
          userId: String(order.buyerId),
          customer_email: order.buyerEmail || "",
          amount: Number(order.amount),
          currency: "BDT",
          method: provider,
          sessionId: String(sessionId),
          updatedAt: now,
        },
        $setOnInsert: { status: "pending", createdAt: now },
        $addToSet: { sessionIds: String(sessionId) },
      },
      { upsert: true }
    );
  } catch (error) {
    if (error?.code === 11000) {
      await col("payments").updateOne(
        { orderId: order._id },
        {
          $set: { sessionId: String(sessionId), updatedAt: new Date() },
          $addToSet: { sessionIds: String(sessionId) },
        }
      );
      return;
    }
    throw error;
  }
}

/**
 * Apply the verified Stripe session to the existing pending payment record
 * and its order via the shared idempotent paid write. Never returns ok:true
 * when the MongoDB update failed.
 */
export async function completeVerifiedStripePayment({ orderId, session, sessionId }) {
  const _id = toObjectId(orderId);
  if (!_id) return { error: "INVALID_ID" };

  const result = await markOrderPaid({
    orderId: _id,
    transactionId: String(session.payment_intent || sessionId),
    amount: Number(session.amount_total || 0) / 100,
    method: "stripe",
    gatewayResponse: {
      id: session.id,
      status: session.status,
      payment_status: session.payment_status,
    },
  });

  if (result?.error || !result?.ok) {
    return { error: result?.error || "UPSTREAM_ERROR" };
  }

  // Persist the Stripe verification fields on the SAME payment document.
  await col("payments").updateOne(
    { orderId: _id },
    {
      $set: {
        sessionId: String(sessionId),
        sessionStatus: session.status,
        payment_status: session.payment_status,
        customer_email: session.customer_details?.email || session.customer_email || "",
        userId: String(session.metadata?.userId || session.metadata?.buyerId || ""),
        payment_date: new Date(),
        payment_intent: session.payment_intent || "",
      },
      $addToSet: { sessionIds: String(sessionId) },
    }
  );

  const payment = await col("payments").findOne({ orderId: _id });
  const order = await col("orders").findOne({ _id });
  if (!payment || payment.status !== "paid" || !order || order.paymentStatus !== "paid") {
    throw new Error("Payment database update could not be confirmed.");
  }

  return { ok: true, alreadyPaid: Boolean(result.alreadyPaid), payment, order };
}

export function findPaymentsPage(filter, skip, pageSize) {
  return Promise.all([
    col("payments").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("payments").countDocuments(filter),
  ]);
}

export function findUsersBriefByIds(ids) {
  const objectIds = [...new Set(ids.filter(Boolean))].map(toObjectId).filter(Boolean);
  if (!objectIds.length) return Promise.resolve([]);
  return col("users")
    .find({ _id: { $in: objectIds } }, { projection: { name: 1, email: 1 } })
    .toArray();
}

export async function findReceiptData(orderObjectId) {
  const [payment, order] = await Promise.all([
    col("payments").findOne({ orderId: orderObjectId }),
    col("orders").findOne({ _id: orderObjectId }),
  ]);
  if (!order) return null;
  const [buyer, seller] = await Promise.all([
    col("users").findOne({ _id: toObjectId(order.buyerId) }, { projection: { name: 1, email: 1 } }),
    col("users").findOne({ _id: toObjectId(order.sellerId) }, { projection: { name: 1, email: 1 } }),
  ]);
  return { order, payment, buyer, seller };
}

export function updateOrderPaymentInit(orderObjectId, patch) {
  return col("orders").updateOne({ _id: orderObjectId }, { $set: { ...patch, updatedAt: new Date() } });
}

export function updateOrderPaymentStatus(orderObjectId, patch, timelineEntry) {
  const ops = { $set: { ...patch, updatedAt: new Date() } };
  if (timelineEntry) ops.$push = { timeline: timelineEntry };
  return col("orders").updateOne({ _id: orderObjectId }, ops);
}
