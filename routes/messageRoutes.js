import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { readPagination, paginate } from "../lib/validate.js";
import { verifyToken, userId } from "../middleware/verifyToken.js";
import { notify } from "../lib/notify.js";

/**
 * /api/messages — buyer ↔ seller conversation scoped to one order.
 *
 * Deliberately polling-based (see build plan §8): no websockets, no extra
 * infrastructure — the drawer re-reads the thread on an interval.
 *
 * A `messages` document is flat on purpose so the two reads that matter are
 * both index-served:
 *   { orderId, recipientId, isRead, createdAt }
 */

const router = Router();

const BODY_MAX = 1000;

function asBody(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, BODY_MAX);
}

/** Shape one message for a given viewer (so the bubble knows its own side). */
function shapeMessage(m, viewerId) {
  return {
    id: String(m._id),
    orderId: String(m.orderId ?? ""),
    senderId: m.senderId,
    senderName: m.senderName ?? "",
    fromMe: m.senderId === viewerId,
    body: m.body,
    createdAt: m.createdAt ?? null,
  };
}

/**
 * Load an order only if the caller is a participant (admin sees all).
 * Returns null when the id is malformed or foreign — the caller 404s.
 */
async function loadOrder(orderId, user) {
  const _id = toObjectId(orderId);
  if (!_id) return null;
  const filter =
    user.role === "admin" ? { _id } : { _id, $or: [{ buyerId: user.id }, { sellerId: user.id }] };
  return col("orders").findOne(filter);
}

/* GET /api/messages/unread — cheap badge poll for the header icon */
router.get("/unread", verifyToken, async (req, res) => {
  const unread = await col("messages").countDocuments({
    recipientId: userId(req),
    isRead: false,
  });
  res.json({ unread });
});

/* GET /api/messages/threads — one row per order the caller is part of */
router.get("/threads", verifyToken, async (req, res) => {
  const uid = userId(req);

  const rows = await col("orders")
    .aggregate([
      { $match: req.user.role === "admin" ? {} : { $or: [{ buyerId: uid }, { sellerId: uid }] } },
      { $sort: { createdAt: -1 } },
      { $limit: 60 },
      {
        $lookup: {
          from: "messages",
          let: { oid: { $toString: "$_id" } },
          pipeline: [
            { $match: { $expr: { $eq: ["$orderId", "$$oid"] } } },
            { $sort: { createdAt: -1 } },
            { $limit: 1 },
          ],
          as: "last",
        },
      },
      {
        $lookup: {
          from: "messages",
          let: { oid: { $toString: "$_id" } },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$orderId", "$$oid"] },
                    { $eq: ["$recipientId", uid] },
                    { $eq: ["$isRead", false] },
                  ],
                },
              },
            },
            { $count: "n" },
          ],
          as: "unread",
        },
      },
      {
        $project: {
          orderId: { $toString: "$_id" },
          buyerId: 1,
          sellerId: 1,
          buyerName: 1,
          sellerName: 1,
          orderStatus: "$status",
          listingTitle: "$listingSnapshot.title",
          listingImage: "$listingSnapshot.image",
          lastBody: { $arrayElemAt: ["$last.body", 0] },
          lastSenderId: { $arrayElemAt: ["$last.senderId", 0] },
          lastAt: { $ifNull: [{ $arrayElemAt: ["$last.createdAt", 0] }, "$createdAt"] },
          unread: { $ifNull: [{ $arrayElemAt: ["$unread.n", 0] }, 0] },
        },
      },
    ])
    .toArray();

  const threads = rows.map((row) => {
    const counterpartyIsBuyer = row.sellerId === uid;
    return {
      orderId: row.orderId,
      orderStatus: row.orderStatus,
      listingTitle: row.listingTitle ?? "",
      listingImage: row.listingImage ?? "",
      counterpartyName:
        (counterpartyIsBuyer ? row.buyerName : row.sellerName) ?? "Bechedaw member",
      counterpartyRole: counterpartyIsBuyer ? "buyer" : "seller",
      lastMessage: row.lastBody ?? "",
      lastSenderId: row.lastSenderId ?? "",
      lastAt: row.lastAt ?? null,
      unread: row.unread ?? 0,
    };
  });

  const unread = threads.reduce((sum, thread) => sum + thread.unread, 0);
  res.json({ data: threads, unread });
});

/* GET /api/messages?orderId=… — the newest page of a thread, returned oldest-first */
router.get("/", verifyToken, async (req, res) => {
  const order = await loadOrder(req.query.orderId, req.user);
  if (!order) return sendError(res, "INVALID_ID", "That order could not be found.");

  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 30, maxSize: 100 });
  const filter = { orderId: String(order._id) };

  const [rows, totalItems] = await Promise.all([
    col("messages").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("messages").countDocuments(filter),
  ]);

  // Newest page first from Mongo, then flipped so the drawer renders top→bottom.
  const data = rows.reverse().map((m) => shapeMessage(m, userId(req)));
  res.json(paginate(data, { page, pageSize, totalItems }));
});

/* POST /api/messages — send { orderId, body } to the other participant */
router.post("/", verifyToken, async (req, res) => {
  const order = await loadOrder(req.body?.orderId, req.user);
  if (!order) return sendError(res, "INVALID_ID", "That order could not be found.");

  const body = asBody(req.body?.body);
  if (body.length < 1) return sendError(res, "VALIDATION", "Type a message before sending.");

  const senderId = userId(req);
  const isBuyer = order.buyerId === senderId;
  const recipientId = isBuyer ? order.sellerId : order.buyerId;
  if (!recipientId) return sendError(res, "CONFLICT", "This order has no counterparty to message.");

  const now = new Date();
  const doc = {
    orderId: String(order._id),
    listingId: order.listingId ? String(order.listingId) : "",
    buyerId: order.buyerId,
    sellerId: order.sellerId,
    senderId,
    recipientId: String(recipientId),
    senderName: req.user.name || order.listingSnapshot?.title || "Bechedaw member",
    body,
    isRead: false,
    createdAt: now,
  };

  const result = await col("messages").insertOne(doc);

  /* The recipient lands on the side of the order they actually own. */
  const recipientSeesOrderUrl = recipientId === order.buyerId
    ? `/dashboard/user/orders/${String(order._id)}`
    : "/dashboard/seller/sales";

  await notify({
    userId: String(recipientId),
    type: "order_status",
    title: "New message about your order",
    message: `${req.user.name} wrote about “${order.listingSnapshot?.title ?? "your order"}”.`,
    link: recipientSeesOrderUrl,
    email: isBuyer ? order.sellerEmail : order.buyerEmail,
  });

  res.status(201).json({ message: shapeMessage({ ...doc, _id: result.insertedId }, senderId) });
});

/* POST /api/messages/read — clear my side of one thread */
router.post("/read", verifyToken, async (req, res) => {
  const order = await loadOrder(req.body?.orderId, req.user);
  if (!order) return sendError(res, "INVALID_ID", "That order could not be found.");

  const result = await col("messages").updateMany(
    { orderId: String(order._id), recipientId: userId(req), isRead: false },
    { $set: { isRead: true, readAt: new Date() } }
  );

  const unread = await col("messages").countDocuments({
    recipientId: userId(req),
    isRead: false,
  });
  res.json({ ok: true, marked: result.modifiedCount, unread });
});

export default router;
