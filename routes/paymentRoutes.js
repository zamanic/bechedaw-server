import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { readPagination, paginate } from "../lib/validate.js";
import { verifyToken, userId } from "../middleware/verifyToken.js";
import { beginCheckout, activeProvider, markOrderPaid } from "../lib/paymentProvider.js";
import { confirmStripeSession } from "../lib/stripe.js";
import { validateSslcommerzCallback, markSslcommerzFailed } from "../lib/sslcommerz.js";
import { streamReceipt } from "../lib/receipt.js";

/** /api/payments — dual adapter: Stripe Checkout + webhook, SSLCommerz init + callbacks. */

const router = Router();

const CLIENT_URL = (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");

/* POST /api/payments/checkout — start a payment (BINV-005) */
router.post("/checkout", verifyToken, async (req, res) => {
  const orderId = String(req.body?.orderId ?? "");
  const _id = toObjectId(orderId);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await col("orders").findOne({ _id, buyerId: userId(req) });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.status === "cancelled" || order.status === "refunded") {
    return sendError(res, "PAYMENT_NOT_ALLOWED", "This order can no longer be paid.");
  }
  if (order.paymentStatus === "paid") {
    return sendError(res, "PAYMENT_NOT_ALLOWED", "This order has already been paid.");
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
  if (result.error) return sendError(res, "UPSTREAM_ERROR", "Could not start checkout. Please try again.");

  res.json({ provider: result.provider, redirectUrl: result.redirectUrl });
});

/* POST /api/payments/stripe/confirm — server-verified confirm for local test flow */
router.post("/stripe/confirm", verifyToken, async (req, res) => {
  const sessionId = String(req.body?.sessionId ?? "");
  if (!sessionId) return sendError(res, "VALIDATION", "A session id is required.");

  let result;
  try {
    result = await confirmStripeSession({ sessionId, userId: userId(req) });
  } catch (error) {
    console.error("[bechedaw] stripe confirm failed:", error?.message ?? error);
    return sendError(res, "UPSTREAM_ERROR", "Could not verify that payment.");
  }
  if (result.error === "NOT_CONFIGURED") return sendError(res, "NOT_CONFIGURED", "Stripe is not configured.");
  if (result.error === "FORBIDDEN") return sendError(res, "FORBIDDEN", "This payment does not belong to you.");
  if (result.error) return sendError(res, result.error === "VALIDATION" ? "VALIDATION" : "UPSTREAM_ERROR", "Could not verify that payment.");

  res.json({ paid: Boolean(result.ok), pending: Boolean(result.pending), alreadyPaid: Boolean(result.alreadyPaid) });
});

/* GET /api/payments/verify — READ-ONLY status check for the success page */
router.get("/verify", verifyToken, async (req, res) => {
  const _id = toObjectId(String(req.query.orderId ?? ""));
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await col("orders").findOne({ _id });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.buyerId !== req.user.id && order.sellerId !== req.user.id && req.user.role !== "admin") {
    return sendError(res, "INVALID_ID", "Order not found.");
  }

  const payment = await col("payments").findOne({ orderId: _id });
  res.json({
    orderId: String(_id),
    status: order.status,
    paymentStatus: order.paymentStatus,
    paid: order.paymentStatus === "paid",
    method: payment?.method ?? activeProvider(),
    transactionId: payment?.transactionId ?? null,
    amount: order.amount,
  });
});

/* ---- SSLCommerz callbacks (public; validated server-side) ---- */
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

router.post("/sslcommerz/success", (req, res) => handleSsl(req, res, "success"));
router.post("/sslcommerz/fail", (req, res) => handleSsl(req, res, "fail"));
router.post("/sslcommerz/cancel", (req, res) => handleSsl(req, res, "cancel"));
router.post("/sslcommerz/ipn", (req, res) => handleSsl(req, res, "ipn"));

/* GET /api/payments/history — role-scoped payment ledger */
router.get("/history", verifyToken, async (req, res) => {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 10 });
  const filter = req.user.role === "admin"
    ? {}
    : req.user.role === "seller"
      ? { sellerId: req.user.id }
      : { buyerId: req.user.id };

  const [rows, totalItems] = await Promise.all([
    col("payments").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("payments").countDocuments(filter),
  ]);

  res.json(
    paginate(
      rows.map((p) => ({
        id: String(p._id),
        orderId: String(p.orderId),
        amount: p.amount,
        currency: p.currency,
        method: p.method,
        status: p.status,
        transactionId: p.transactionId,
        paidAt: p.paidAt ?? null,
        createdAt: p.createdAt ?? null,
      })),
      { page, pageSize, totalItems }
    )
  );
});

/* GET /api/payments/:orderId/receipt — branded PDF for a paid order */
router.get("/:orderId/receipt", verifyToken, async (req, res) => {
  const _id = toObjectId(req.params.orderId);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await col("orders").findOne({ _id });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");

  const allowed =
    req.user.role === "admin" || order.buyerId === req.user.id || order.sellerId === req.user.id;
  if (!allowed) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.paymentStatus !== "paid") return sendError(res, "CONFLICT", "A receipt is available only after payment.");

  const [payment, buyer, seller] = await Promise.all([
    col("payments").findOne({ orderId: _id }),
    col("user").findOne({ _id: toObjectId(order.buyerId) }, { projection: { name: 1, email: 1 } }),
    col("user").findOne({ _id: toObjectId(order.sellerId) }, { projection: { name: 1, email: 1 } }),
  ]);

  streamReceipt({ order, payment: payment ?? {}, buyer, seller }, res);
});

/* POST /api/payments/mark-paid — dev/testing helper only (guarded) */
router.post("/mark-paid", verifyToken, async (req, res) => {
  if (process.env.ALLOW_TEST_PAYMENTS !== "true") {
    return sendError(res, "FORBIDDEN", "Manual payment confirmation is disabled.");
  }
  const _id = toObjectId(String(req.body?.orderId ?? ""));
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");
  const order = await col("orders").findOne({ _id });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  const result = await markOrderPaid({
    orderId: _id,
    transactionId: `manual_${Date.now()}`,
    amount: order.amount,
    method: activeProvider(),
    gatewayResponse: { manual: true },
  });
  res.json({ ok: Boolean(result.ok), alreadyPaid: Boolean(result.alreadyPaid) });
});

export default router;
