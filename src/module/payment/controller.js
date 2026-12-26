import { sendError } from "../../../lib/errors.js";
import { readPagination, paginate } from "../../../lib/validate.js";
import { beginCheckout, activeProvider, markOrderPaid } from "../../../lib/paymentProvider.js";
import { getStripe, retrieveCheckoutSession } from "../../../lib/stripe.js";
import { validateSslcommerzCallback, markSslcommerzFailed } from "../../../lib/sslcommerz.js";
import { streamReceipt } from "../../../lib/receipt.js";
import { toObjectId } from "../../config/db.js";
import { userId } from "../../middleware/verifyToken.js";
import {
  findOrderByObjectId,
  findBuyerOrder,
  findPaymentByOrderId,
  findPaymentBySessionId,
  upsertPendingCheckoutPayment,
  completeVerifiedStripePayment,
  findPaymentsPage,
  findUsersBriefByIds,
  findReceiptData,
} from "./model.js";

const CLIENT_URL = (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");

/* POST /payments/checkout — start a Stripe/SSLCommerz checkout for an order. */
export async function startCheckout(req, res) {
  const orderId = String(req.body?.orderId ?? "");
  const _id = toObjectId(orderId);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await findBuyerOrder(orderId, userId(req));
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.status === "cancelled" || order.status === "refunded") {
    return sendError(res, "PAYMENT_NOT_ALLOWED", "This order can no longer be paid.");
  }
  if (order.paymentStatus === "paid") {
    return sendError(res, "PAYMENT_NOT_ALLOWED", "This order has already been paid.");
  }

  // Reuse an open Stripe Checkout Session if one is already pending on the order.
  const provider = activeProvider();
  const existingPayment = await findPaymentByOrderId(_id);
  const stripe = getStripe();
  if (provider === "stripe" && existingPayment?.sessionId && stripe) {
    try {
      const openSession = await stripe.checkout.sessions.retrieve(existingPayment.sessionId);
      if (openSession?.status === "open" && openSession.url) {
        return res.json({ provider, redirectUrl: openSession.url, sessionId: openSession.id });
      }
    } catch {
      // Fall through and create a fresh session below.
    }
  }

  let result;
  try {
    result = await beginCheckout({ order });
  } catch (error) {
    console.error("[bechedaw] checkout failed:", error?.message ?? error);
    return sendError(res, "UPSTREAM_ERROR", "Could not start checkout. Please try again.");
  }
  if (result.error === "NOT_CONFIGURED") {
    return sendError(res, "NOT_CONFIGURED", "Payments are not configured on this server yet.");
  }
  if (result.error || !result.redirectUrl) {
    return sendError(res, "UPSTREAM_ERROR", "Could not start checkout. Please try again.");
  }

  // Save the Checkout Session ID on the pending Payment record BEFORE redirect.
  if (result.sessionId) {
    await upsertPendingCheckoutPayment({
      order,
      provider: result.provider || provider,
      sessionId: result.sessionId,
    });
  }

  res.json({
    provider: result.provider,
    redirectUrl: result.redirectUrl,
    sessionId: result.sessionId ?? null,
  });
}

/**
 * Shared verification core for POST /payments/checkout-verify.
 * Pure decision logic over Stripe + model results; never creates duplicate rows.
 */
async function verifySessionForUser({ sessionId, user }) {
  if (!sessionId) {
    return { success: false, message: "Session ID is required" };
  }
  if (!getStripe()) {
    return { success: false, message: "Stripe is not configured on this server" };
  }

  let session;
  try {
    session = await retrieveCheckoutSession(sessionId);
  } catch {
    return { success: false, message: "Invalid Checkout Session ID" };
  }

  if (session.status !== "complete" || session.payment_status !== "paid") {
    return {
      success: false,
      pending: session.status === "complete" && session.payment_status === "unpaid",
      message: "Payment verification failed",
      status: session.status,
      payment_status: session.payment_status,
    };
  }

  const sessionUserId = session.metadata?.userId || session.metadata?.buyerId;
  if (!sessionUserId || String(sessionUserId) !== String(user.id)) {
    return {
      success: false,
      message: "This session does not belong to the logged-in user",
    };
  }

  const metaOrderId = session.metadata?.orderId || session.client_reference_id;
  let existingPayment = await findPaymentBySessionId(sessionId);
  if (!existingPayment && metaOrderId && toObjectId(metaOrderId)) {
    existingPayment = await findPaymentByOrderId(toObjectId(metaOrderId));
  }

  if (!existingPayment) {
    // Never silently create unrelated payment records — fix session mapping instead.
    console.error("[bechedaw] checkout-verify: no payment record mapped for session", sessionId, "order", metaOrderId);
    return {
      success: false,
      message: "Payment record could not be found for this checkout session",
    };
  }

  if (String(existingPayment.buyerId) !== String(user.id)) {
    return { success: false, message: "This payment does not belong to the logged-in user" };
  }

  const orderIdStr = String(existingPayment.orderId);
  const order = await findOrderByObjectId(existingPayment.orderId);
  if (!order) {
    return { success: false, message: "Associated order could not be found" };
  }

  // Verify expected amount and currency against MongoDB records.
  const expectedMinor = Math.round(Number(existingPayment.amount ?? order.amount) * 100);
  const actualMinor = Math.round(Number(session.amount_total || 0));
  const sessionCurrency = String(session.currency || "bdt").toUpperCase();
  if (actualMinor !== expectedMinor || sessionCurrency !== "BDT") {
    return { success: false, message: "Payment amount or currency does not match the order" };
  }

  if (existingPayment.status === "paid") {
    // Already Success: return a successful response WITHOUT creating another record.
    return {
      success: true,
      alreadyVerified: true,
      message: "Payment verified successfully",
      orderId: orderIdStr,
      paymentStatus: order.paymentStatus || "paid",
      status: "paid",
      amount: existingPayment.amount,
      transactionId: existingPayment.transactionId ?? null,
    };
  }

  try {
    const completed = await completeVerifiedStripePayment({ orderId: orderIdStr, session, sessionId });
    if (completed?.error || !completed?.ok) {
      return { success: false, message: "Could not save the verified payment in the database" };
    }
    return {
      success: true,
      alreadyVerified: Boolean(completed.alreadyPaid),
      message: "Payment verified successfully",
      orderId: orderIdStr,
      paymentStatus: completed.order.paymentStatus,
      status: completed.payment.status,
      amount: completed.payment.amount,
      transactionId: completed.payment.transactionId ?? null,
    };
  } catch (error) {
    console.error("[bechedaw] checkout-verify db failure:", error?.message ?? error);
    return { success: false, message: "Payment database update failed. Please retry verification." };
  }
}

/* POST /payments/checkout-verify — authenticated Stripe session verification. */
export async function checkoutVerify(req, res) {
  const sessionId = String(req.body?.sessionId ?? "").trim();
  const result = await verifySessionForUser({ sessionId, user: req.user });
  res.json(result);
}

/* POST /payments/stripe/confirm — legacy alias kept for older callers. */
export async function confirmStripePayment(req, res) {
  const sessionId = String(req.body?.sessionId ?? "").trim();
  const result = await verifySessionForUser({ sessionId, user: req.user });
  if (result.success) {
    return res.json({ paid: true, pending: false, alreadyPaid: Boolean(result.alreadyVerified), orderId: result.orderId });
  }
  return res.json({ paid: false, pending: Boolean(result.pending), message: result.message });
}

/* GET /payments/verify — READ-ONLY status check for the success page. */
export async function getPaymentVerifyStatus(req, res) {
  const _id = toObjectId(String(req.query.orderId ?? ""));
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await findOrderByObjectId(_id);
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.buyerId !== req.user.id && order.sellerId !== req.user.id && req.user.role !== "admin") {
    return sendError(res, "INVALID_ID", "Order not found.");
  }

  const payment = await findPaymentByOrderId(_id);
  res.json({
    orderId: String(_id),
    status: order.status,
    paymentStatus: order.paymentStatus,
    paid: order.paymentStatus === "paid",
    method: payment?.method ?? activeProvider(),
    transactionId: payment?.transactionId ?? null,
    amount: order.amount,
  });
}

/* SSLCommerz callbacks (public; validated server-side). */
async function handleSsl(req, res, kind) {
  const payload = { ...req.body, ...req.query };
  try {
    if (kind === "success" || kind === "ipn") {
      const result = await validateSslcommerzCallback(payload);
      if (result?.ok || result?.alreadyPaid) {
        return res.redirect(303, `${CLIENT_URL}/checkout/success?orderId=${result.orderId ?? payload.value_a ?? ""}`);
      }
      return res.redirect(303, `${CLIENT_URL}/checkout/cancel?orderId=${payload.value_a ?? ""}`);
    }
    await markSslcommerzFailed(payload, kind === "cancel" ? "cancelled" : "failed");
    return res.redirect(303, `${CLIENT_URL}/checkout/cancel?orderId=${payload.value_a ?? ""}`);
  } catch (error) {
    console.error("[bechedaw] sslcommerz callback error:", error?.message ?? error);
    return res.redirect(303, `${CLIENT_URL}/checkout/cancel`);
  }
}

export const sslSuccess = (req, res) => handleSsl(req, res, "success");
export const sslFail = (req, res) => handleSsl(req, res, "fail");
export const sslCancel = (req, res) => handleSsl(req, res, "cancel");
export const sslIpn = (req, res) => handleSsl(req, res, "ipn");

/* GET /payments/history — role-scoped payment ledger. */
export async function getPaymentHistory(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 10 });
  const filter = req.user.role === "admin"
    ? {}
    : req.user.role === "seller"
      ? { sellerId: req.user.id }
      : { buyerId: req.user.id };

  const [rows, totalItems] = await findPaymentsPage(filter, skip, pageSize);
  const people = await findUsersBriefByIds(rows.flatMap((p) => [p.buyerId, p.sellerId]));
  const nameById = new Map(people.map((u) => [String(u._id), u.name || u.email || ""]));

  res.json(
    paginate(
      rows.map((p) => ({
        id: String(p._id),
        orderId: String(p.orderId),
        buyerId: p.buyerId ?? null,
        buyerName: nameById.get(String(p.buyerId)) || "Unknown buyer",
        sellerId: p.sellerId ?? null,
        sellerName: nameById.get(String(p.sellerId)) || "Unknown seller",
        amount: p.amount,
        currency: p.currency,
        method: p.method,
        status: p.status,
        sessionId: p.sessionId ?? null,
        transactionId: p.transactionId ?? null,
        paidAt: p.paidAt ?? null,
        createdAt: p.createdAt ?? null,
      })),
      { page, pageSize, totalItems }
    )
  );
}

/* GET /payments/:orderId/receipt — branded PDF for a paid order. */
export async function downloadReceipt(req, res) {
  const _id = toObjectId(req.params.orderId);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const data = await findReceiptData(_id);
  if (!data || !data.order) return sendError(res, "INVALID_ID", "Order not found.");
  const { order } = data;

  const allowed = req.user.role === "admin" || order.buyerId === req.user.id || order.sellerId === req.user.id;
  if (!allowed) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.paymentStatus !== "paid") return sendError(res, "CONFLICT", "A receipt is available only after payment.");

  await streamReceipt({ order, payment: data.payment ?? {}, buyer: data.buyer, seller: data.seller }, res);
}

/* POST /payments/mark-paid — dev/testing helper only (guarded by env flag). */
export async function manualMarkPaid(req, res) {
  if (process.env.ALLOW_TEST_PAYMENTS !== "true") {
    return sendError(res, "FORBIDDEN", "Manual payment confirmation is disabled.");
  }
  const _id = toObjectId(String(req.body?.orderId ?? ""));
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");
  const order = await findOrderByObjectId(_id);
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  const result = await markOrderPaid({
    orderId: _id,
    transactionId: `manual_${Date.now()}`,
    amount: order.amount,
    method: activeProvider(),
    gatewayResponse: { manual: true },
  });
  res.json({ ok: Boolean(result.ok), alreadyPaid: Boolean(result.alreadyPaid) });
}
