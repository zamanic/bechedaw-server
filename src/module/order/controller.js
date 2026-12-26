import { sendError } from "../../../lib/errors.js";
import { getStripe } from "../../../lib/stripe.js";
import { validateOrder, readPagination, paginate } from "../../../lib/validate.js";
import { notify } from "../../../lib/notify.js";
import { toObjectId } from "../../config/db.js";
import { userId } from "../../middleware/verifyToken.js";
import {
  findOrderByFilter,
  findListingByObjectId,
  findOrderIdempotency,
  insertOrder,
  findOrdersPage,
  findPaymentByOrderObjectId,
  updateOrderById,
  updatePaymentByOrder,
  findUserBriefById,
} from "./model.js";

function shape(o) {
  return {
    id: String(o._id),
    buyerId: o.buyerId,
    buyerName: o.buyerName ?? "",
    buyerEmail: o.buyerEmail ?? "",
    sellerId: o.sellerId,
    sellerName: o.sellerName ?? "",
    listingId: o.listingId ? String(o.listingId) : "",
    listingSnapshot: o.listingSnapshot ?? {},
    amount: o.amount,
    status: o.status,
    paymentStatus: o.paymentStatus,
    shippingAddress: o.shippingAddress,
    note: o.note ?? "",
    timeline: o.timeline ?? [],
    createdAt: o.createdAt ?? null,
    updatedAt: o.updatedAt ?? null,
  };
}

function scopeFor(user) {
  if (user.role === "admin") return {};
  return { $or: [{ buyerId: user.id }, { sellerId: user.id }] };
}

export async function createOrder(req, res) {
  const { error, value } = validateOrder(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  const listingId = toObjectId(value.listingId);
  if (!listingId) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await findListingByObjectId(listingId);
  if (!listing || listing.isDeleted) return sendError(res, "INVALID_ID", "Listing not found.");
  if (listing.status !== "active") return sendError(res, "CONFLICT", "This listing is not available for purchase.");
  if (listing.sellerId === req.user.id) return sendError(res, "VALIDATION", "You cannot buy your own listing.");

  const idempotencyKey = String(req.headers["idempotency-key"] || "").trim();
  if (idempotencyKey) {
    const existing = await findOrderIdempotency(idempotencyKey, req.user.id);
    if (existing) return res.json({ order: shape(existing), idempotent: true });
  }

  const seller = await findUserBriefById(listing.sellerId);

  const now = new Date();
  const doc = {
    buyerId: req.user.id,
    buyerName: req.user.name,
    buyerEmail: req.user.email,
    sellerId: listing.sellerId,
    sellerName: seller?.name ?? listing.sellerName ?? "",
    sellerEmail: seller?.email ?? "",
    listingId: listing._id,
    listingSnapshot: {
      title: listing.title,
      image: listing.images?.[0] ?? "",
      price: listing.price,
      condition: listing.condition,
      categoryName: listing.categoryName ?? "",
    },
    amount: listing.price,
    status: "pending",
    paymentStatus: "unpaid",
    shippingAddress: value.shippingAddress,
    note: value.note,
    // Omit entirely when empty — the driver serialises `undefined` as null,
    // which would pollute the partial unique index and idempotency lookup.
    ...(idempotencyKey ? { idempotencyKey } : {}),
    timeline: [{ status: "pending", note: "Order placed. Awaiting payment.", at: now }],
    createdAt: now,
    updatedAt: now,
  };

  let result;
  try {
    result = await insertOrder(doc);
  } catch (err) {
    if (err?.code === 11000 && idempotencyKey) {
      const existing = await findOrderIdempotency(idempotencyKey, req.user.id);
      if (existing) return res.json({ order: shape(existing), idempotent: true });
    }
    throw err;
  }

  await notify({
    userId: listing.sellerId,
    type: "order_placed",
    title: "New order received",
    message: `${req.user.name} placed an order for “${listing.title}”. You will be notified once payment is confirmed.`,
    link: "/dashboard/seller?tab=orders",
    email: seller?.email,
  });

  res.status(201).json({ order: shape({ ...doc, _id: result.insertedId }) });
}

export async function getOrders(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 10 });
  const filter = { ...scopeFor(req.user) };

  if (req.user.role === "admin") {
    if (req.query.scope === "buyer") filter.buyerId = req.user.id;
    else if (req.query.scope === "seller") filter.sellerId = req.user.id;
  } else if (req.query.scope === "buyer") {
    delete filter.$or;
    filter.buyerId = req.user.id;
  } else if (req.query.scope === "seller") {
    delete filter.$or;
    filter.sellerId = req.user.id;
  }

  if (req.query.status) filter.status = String(req.query.status);

  const [rows, totalItems] = await findOrdersPage(filter, skip, pageSize);
  res.json(paginate(rows.map(shape), { page, pageSize, totalItems }));
}

export async function getOrderById(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await findOrderByFilter({ _id, ...scopeFor(req.user) });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");

  const payment = await findPaymentByOrderObjectId(_id);
  res.json({
    order: shape(order),
    payment: payment
      ? {
          id: String(payment._id),
          method: payment.method,
          status: payment.status,
          transactionId: payment.transactionId,
          amount: payment.amount,
          paidAt: payment.paidAt ?? null,
        }
      : null,
  });
}

export async function shipOrder(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await findOrderByFilter({ _id, sellerId: userId(req) });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.paymentStatus !== "paid") return sendError(res, "CONFLICT", "This order has not been paid yet.");
  if (order.status !== "confirmed") return sendError(res, "CONFLICT", `Only confirmed orders can be shipped (current: ${order.status}).`);

  await updateOrderById(_id, {
    $set: { status: "shipped", updatedAt: new Date() },
    $push: { timeline: { status: "shipped", note: String(req.body?.note ?? "Order shipped.").slice(0, 200), at: new Date() } },
  });
  await notify({
    userId: order.buyerId,
    type: "order_status",
    title: "Your order has shipped",
    message: `“${order.listingSnapshot?.title}” is on its way.`,
    link: `/dashboard/user?tab=orders&order=${_id}`,
    email: order.buyerEmail,
  });
  res.json({ ok: true, status: "shipped" });
}

export async function deliverOrder(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await findOrderByFilter({ _id, $or: [{ buyerId: req.user.id }, { sellerId: req.user.id }] });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.status !== "shipped") return sendError(res, "CONFLICT", `Only shipped orders can be delivered (current: ${order.status}).`);

  await updateOrderById(_id, {
    $set: { status: "delivered", updatedAt: new Date() },
    $push: { timeline: { status: "delivered", note: "Order delivered and confirmed.", at: new Date() } },
  });

  const counterparty = req.user.id === order.buyerId
    ? { userId: order.sellerId, email: order.sellerEmail, msg: "Buyer confirmed delivery." }
    : { userId: order.buyerId, email: order.buyerEmail, msg: "Seller confirmed delivery. You can now leave a review." };

  await notify({
    userId: counterparty.userId,
    type: "order_status",
    title: "Order delivered",
    message: `${counterparty.msg} (“${order.listingSnapshot?.title}”)`,
    link: `/dashboard/${req.user.id === order.buyerId ? "user?tab=orders" : "seller?tab=orders"}`,
    email: counterparty.email,
  });
  res.json({ ok: true, status: "delivered" });
}

export async function cancelOrder(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const filter = req.user.role === "admin" ? { _id } : { _id, buyerId: req.user.id };
  const order = await findOrderByFilter(filter);
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (["shipped", "delivered", "cancelled", "refunded"].includes(order.status)) {
    return sendError(res, "CONFLICT", `A ${order.status} order cannot be cancelled.`);
  }

  await updateOrderById(_id, {
    $set: { status: "cancelled", updatedAt: new Date() },
    $push: { timeline: { status: "cancelled", note: String(req.body?.reason ?? "Order cancelled.").slice(0, 200), at: new Date() } },
  });
  await notify({
    userId: order.sellerId,
    type: "order_status",
    title: "Order cancelled",
    message: `Order ${String(_id).slice(-8)} for “${order.listingSnapshot?.title}” was cancelled.`,
    link: "/dashboard/seller?tab=orders",
    email: order.sellerEmail,
  });
  res.json({ ok: true, status: "cancelled" });
}

export async function refundOrder(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await findOrderByFilter({ _id });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.paymentStatus !== "paid") return sendError(res, "CONFLICT", "Only paid orders can be refunded.");

  // Issue the gateway refund first for Stripe-paid orders; only flip database
  // state after Stripe confirms the refund so local records never drift.
  const payment = await findPaymentByOrderObjectId(_id);
  const stripe = getStripe();
  if (payment?.method === "stripe" && payment.payment_intent && stripe) {
    try {
      await stripe.refunds.create({ payment_intent: String(payment.payment_intent) });
    } catch (error) {
      return sendError(
        res,
        "UPSTREAM_ERROR",
        `Stripe refund failed: ${String(error?.message ?? "gateway error").slice(0, 180)}`
      );
    }
  }

  await updateOrderById(_id, {
    $set: { status: "refunded", paymentStatus: "refunded", updatedAt: new Date() },
    $push: { timeline: { status: "refunded", note: "Refund issued by admin.", at: new Date() } },
  });
  await updatePaymentByOrder(_id, { status: "refunded" });
  await Promise.all([
    notify({ userId: order.buyerId, type: "order_status", title: "Order refunded", message: `Your order was refunded (BDT ${Number(order.amount).toLocaleString("en-US")}).`, link: `/orders/${_id}`, email: order.buyerEmail }),
    notify({ userId: order.sellerId, type: "order_status", title: "Order refunded", message: `Order ${String(_id).slice(-8)} was refunded by an admin.`, link: "/dashboard/seller?tab=orders", email: order.sellerEmail }),
  ]);
  res.json({ ok: true, status: "refunded" });
}
