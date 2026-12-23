import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { validateOrder, readPagination, paginate } from "../lib/validate.js";
import { verifyToken, verifyApprovedSeller, verifyAdmin, userId } from "../middleware/verifyToken.js";
import { notify } from "../lib/notify.js";

/** /api/orders — lifecycle: pending → confirmed → shipped → delivered (CONTRACT §6.2). */

const router = Router();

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

/** Resolve an order only if the caller is allowed to see it (else null → 404). */
function scopeFor(user) {
  if (user.role === "admin") return {};
  return { $or: [{ buyerId: user.id }, { sellerId: user.id }] };
}

/* POST /api/orders — create (idempotent, DB-priced, snapshot) */
router.post("/", verifyToken, async (req, res) => {
  const { error, value } = validateOrder(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  const listingId = toObjectId(value.listingId);
  if (!listingId) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await col("listings").findOne({ _id: listingId });
  if (!listing || listing.isDeleted) return sendError(res, "INVALID_ID", "Listing not found.");
  if (listing.status !== "active") return sendError(res, "CONFLICT", "This listing is not available for purchase.");
  if (listing.sellerId === req.user.id) return sendError(res, "VALIDATION", "You cannot buy your own listing.");

  const idempotencyKey = String(req.headers["idempotency-key"] || "").trim();
  if (idempotencyKey) {
    const existing = await col("orders").findOne({ idempotencyKey, buyerId: req.user.id });
    if (existing) return res.json({ order: shape(existing), idempotent: true });
  }

  const seller = await col("user").findOne(
    { _id: toObjectId(listing.sellerId) },
    { projection: { name: 1, email: 1 } }
  );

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
    amount: listing.price, // BINV-002 — always the DB price
    status: "pending",
    paymentStatus: "unpaid",
    shippingAddress: value.shippingAddress,
    note: value.note,
    idempotencyKey: idempotencyKey || undefined,
    timeline: [{ status: "pending", note: "Order placed. Awaiting payment.", at: now }],
    createdAt: now,
    updatedAt: now,
  };

  let result;
  try {
    result = await col("orders").insertOne(doc);
  } catch (err) {
    if (err?.code === 11000 && idempotencyKey) {
      const existing = await col("orders").findOne({ idempotencyKey, buyerId: req.user.id });
      if (existing) return res.json({ order: shape(existing), idempotent: true });
    }
    throw err;
  }

  await notify({
    userId: listing.sellerId,
    type: "order_placed",
    title: "New order received",
    message: `${req.user.name} placed an order for “${listing.title}”. You will be notified once payment is confirmed.`,
    link: "/dashboard/seller/sales",
    email: seller?.email,
  });

  res.status(201).json({ order: shape({ ...doc, _id: result.insertedId }) });
});

/* GET /api/orders — role-scoped list with status filter + pagination */
router.get("/", verifyToken, async (req, res) => {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 10 });
  const filter = { ...scopeFor(req.user) };

  if (req.user.role === "admin") {
    if (req.query.scope === "buyer") filter.buyerId = req.user.id;
    else if (req.query.scope === "seller") filter.sellerId = req.user.id;
  } else if (req.query.scope === "buyer") {
    filter.$or = undefined;
    filter.buyerId = req.user.id;
  } else if (req.query.scope === "seller") {
    filter.$or = undefined;
    filter.sellerId = req.user.id;
  }

  if (req.query.status) filter.status = String(req.query.status);

  const [rows, totalItems] = await Promise.all([
    col("orders").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("orders").countDocuments(filter),
  ]);
  res.json(paginate(rows.map(shape), { page, pageSize, totalItems }));
});

/* GET /api/orders/:id — scoped detail (404 when not owned) */
router.get("/:id", verifyToken, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await col("orders").findOne({ _id, ...scopeFor(req.user) });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");

  const payment = await col("payments").findOne({ orderId: _id });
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
});

/* PATCH /api/orders/:id/ship — seller ships a paid, confirmed order */
router.patch("/:id/ship", verifyApprovedSeller, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await col("orders").findOne({ _id, sellerId: userId(req) });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.paymentStatus !== "paid") return sendError(res, "CONFLICT", "This order has not been paid yet.");
  if (order.status !== "confirmed") return sendError(res, "CONFLICT", `Only confirmed orders can be shipped (current: ${order.status}).`);

  const now = new Date();
  await col("orders").updateOne(
    { _id },
    {
      $set: { status: "shipped", updatedAt: now },
      $push: { timeline: { status: "shipped", note: String(req.body?.note ?? "Order shipped.").slice(0, 200), at: now } },
    }
  );
  await notify({
    userId: order.buyerId,
    type: "order_status",
    title: "Your order has shipped",
    message: `“${order.listingSnapshot?.title}” is on its way.`,
    link: `/dashboard/user/orders/${_id}`,
    email: order.buyerEmail,
  });
  res.json({ ok: true, status: "shipped" });
});

/* PATCH /api/orders/:id/deliver — buyer or seller confirms delivery */
router.patch("/:id/deliver", verifyToken, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await col("orders").findOne({ _id, $or: [{ buyerId: req.user.id }, { sellerId: req.user.id }] });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.status !== "shipped") return sendError(res, "CONFLICT", `Only shipped orders can be delivered (current: ${order.status}).`);

  const now = new Date();
  await col("orders").updateOne(
    { _id },
    {
      $set: { status: "delivered", updatedAt: now },
      $push: { timeline: { status: "delivered", note: "Order delivered and confirmed.", at: now } },
    }
  );

  const counterparty = req.user.id === order.buyerId
    ? { userId: order.sellerId, email: order.sellerEmail, msg: "Buyer confirmed delivery." }
    : { userId: order.buyerId, email: order.buyerEmail, msg: "Seller confirmed delivery. You can now leave a review." };

  await notify({
    userId: counterparty.userId,
    type: "order_status",
    title: "Order delivered",
    message: `${counterparty.msg} (“${order.listingSnapshot?.title}”)`,
    link: `/dashboard/${req.user.id === order.buyerId ? "user/orders" : "seller/sales"}`,
    email: counterparty.email,
  });
  res.json({ ok: true, status: "delivered" });
});

/* PATCH /api/orders/:id/cancel — buyer or admin, before shipping */
router.patch("/:id/cancel", verifyToken, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const filter = req.user.role === "admin" ? { _id } : { _id, buyerId: req.user.id };
  const order = await col("orders").findOne(filter);
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (["shipped", "delivered", "cancelled", "refunded"].includes(order.status)) {
    return sendError(res, "CONFLICT", `A ${order.status} order cannot be cancelled.`);
  }

  const now = new Date();
  await col("orders").updateOne(
    { _id },
    {
      $set: { status: "cancelled", updatedAt: now },
      $push: { timeline: { status: "cancelled", note: String(req.body?.reason ?? "Order cancelled.").slice(0, 200), at: now } },
    }
  );
  await notify({
    userId: order.sellerId,
    type: "order_status",
    title: "Order cancelled",
    message: `Order ${String(_id).slice(-8)} for “${order.listingSnapshot?.title}” was cancelled.`,
    link: "/dashboard/seller/sales",
    email: order.sellerEmail,
  });
  res.json({ ok: true, status: "cancelled" });
});

/* POST /api/orders/:id/refund — admin */
router.post("/:id/refund", verifyAdmin, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await col("orders").findOne({ _id });
  if (!order) return sendError(res, "INVALID_ID", "Order not found.");
  if (order.paymentStatus !== "paid") return sendError(res, "CONFLICT", "Only paid orders can be refunded.");

  const now = new Date();
  await col("orders").updateOne(
    { _id },
    {
      $set: { status: "refunded", paymentStatus: "refunded", updatedAt: now },
      $push: { timeline: { status: "refunded", note: "Refund issued by admin.", at: now } },
    }
  );
  await col("payments").updateOne({ orderId: _id }, { $set: { status: "refunded", updatedAt: now } });
  await Promise.all([
    notify({ userId: order.buyerId, type: "order_status", title: "Order refunded", message: `Your order was refunded (BDT ${Number(order.amount).toLocaleString("en-US")}).`, link: `/dashboard/user/orders/${_id}`, email: order.buyerEmail }),
    notify({ userId: order.sellerId, type: "order_status", title: "Order refunded", message: `Order ${String(_id).slice(-8)} was refunded by an admin.`, link: "/dashboard/seller/sales", email: order.sellerEmail }),
  ]);
  res.json({ ok: true, status: "refunded" });
});

export default router;
