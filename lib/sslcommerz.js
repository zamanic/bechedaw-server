import SSLCommerzPayment from "sslcommerz-lts";
import { col, toObjectId } from "./mongo.js";
import { markOrderPaid } from "./paymentProvider.js";

/**
 * SSLCommerz (Bangladesh) — init + `val_id` validation (CONTRACT §6.1).
 *
 * Mirrors the Railway Express part-4 reference: build the `init` payload with
 * the amount taken from the DB order, redirect to `GatewayPageURL`, then
 * validate `val_id` server-side before marking anything paid.
 */

function credentials() {
  const store_id = process.env.SSLCOMMERZ_STORE_ID;
  const store_passwd = process.env.SSLCOMMERZ_STORE_PASS;
  const is_live = String(process.env.SSLCOMMERZ_STORE_IS_LIVE).toLowerCase() === "true";
  if (!store_id || !store_passwd) return null;
  return { store_id, store_passwd, is_live };
}

export function sslcommerzConfigured() {
  return Boolean(credentials());
}

function apiBase() {
  return (process.env.API_URL || `http://localhost:${process.env.PORT || 8000}`).replace(/\/+$/, "");
}

/** Create an SSLCommerz session and return `{ redirectUrl }`. */
export async function createSslcommerzPayment({ order, title }) {
  const creds = credentials();
  if (!creds) return { error: "NOT_CONFIGURED" };

  const api = apiBase();
  const sslcz = new SSLCommerzPayment(creds.store_id, creds.store_passwd, creds.is_live);

  const data = {
    total_amount: Number(order.amount),
    currency: "BDT",
    tran_id: `BDC${String(order._id).slice(-10)}${Date.now().toString().slice(-4)}`,
    success_url: `${api}/api/payments/sslcommerz/success`,
    fail_url: `${api}/api/payments/sslcommerz/fail`,
    cancel_url: `${api}/api/payments/sslcommerz/cancel`,
    ipn_url: `${api}/api/payments/sslcommerz/ipn`,
    shipping_method: "Courier",
    product_name: title.slice(0, 100),
    product_category: "Marketplace",
    product_profile: "general",
    cus_name: order.buyerName || "Bechedaw Buyer",
    cus_email: order.buyerEmail || "buyer@bechedaw.com",
    cus_add1: order.shippingAddress || "Dhaka",
    cus_city: "Dhaka",
    cus_country: "Bangladesh",
    cus_phone: "01700000000",
    ship_name: order.buyerName || "Bechedaw Buyer",
    ship_add1: order.shippingAddress || "Dhaka",
    ship_city: "Dhaka",
    ship_country: "Bangladesh",
  };

  const response = await sslcz.init(data);
  if (!response?.GatewayPageURL) return { error: "UPSTREAM_ERROR" };

  await col("orders").updateOne(
    { _id: toObjectId(order._id) },
    { $set: { "paymentInit.tranId": data.tran_id, "paymentInit.provider": "sslcommerz", updatedAt: new Date() } }
  );

  return { redirectUrl: response.GatewayPageURL, tranId: data.tran_id };
}

/**
 * Validate an SSLCommerz `val_id` server-side, then mark the order paid.
 * `payload` is the POST body SSLCommerz sends to our callback URLs.
 */
export async function validateSslcommerzCallback(payload) {
  const creds = credentials();
  if (!creds) return { error: "NOT_CONFIGURED" };

  const val_id = payload?.val_id;
  const orderId = payload?.value_a || payload?.orderId;
  if (!val_id) return { error: "VALIDATION" };

  const sslcz = new SSLCommerzPayment(creds.store_id, creds.store_passwd, creds.is_live);
  const validation = await sslcz.validate({ val_id });

  if (validation?.status !== "VALID" && validation?.status !== "VALIDATED") {
    return { ok: false, invalid: true, gatewayResponse: validation };
  }

  const tran_id = validation?.tran_id || payload?.tran_id || `ssl_${Date.now()}`;

  // Resolve the order: prefer the tran_id we stored at init time.
  let order = null;
  if (orderId) order = await col("orders").findOne({ _id: toObjectId(orderId) });
  if (!order && tran_id) order = await col("orders").findOne({ "paymentInit.tranId": tran_id });
  if (!order) return { error: "INVALID_ID" };

  const amount = Number(validation.amount || payload.amount || order.amount);

  const result = await markOrderPaid({
    orderId: order._id,
    transactionId: String(validation.bank_tran_id || validation.tran_id || tran_id),
    amount,
    method: "sslcommerz",
    gatewayResponse: {
      status: validation.status,
      tran_id: validation.tran_id,
      bank_tran_id: validation.bank_tran_id,
    },
  });

  return { ...result, orderId: String(order._id) };
}

/** Mark a failed/cancelled attempt (does not touch a paid order). */
export async function markSslcommerzFailed(payload, status = "failed") {
  const orderId = payload?.value_a || payload?.orderId;
  const _id = toObjectId(orderId);
  if (!_id) return { ok: false };

  const order = await col("orders").findOne({ _id });
  if (!order || order.paymentStatus === "paid") return { ok: false };

  await col("orders").updateOne(
    { _id },
    {
      $set: { paymentStatus: status === "cancelled" ? "unpaid" : "failed", updatedAt: new Date() },
      $push: { timeline: { status: "payment_failed", note: `SSLCommerz ${status}.`, at: new Date() } },
    }
  );
  return { ok: true, orderId: String(_id) };
}
