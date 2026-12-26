import { sendError } from "../../../lib/errors.js";
import { readPagination, paginate } from "../../../lib/validate.js";
import { notify } from "../../../lib/notify.js";
import { userId } from "../../middleware/verifyToken.js";
import {
  findOrderForParticipant,
  countUnreadMessages,
  findMessageThreads,
  findMessagesPage,
  insertMessage,
  markThreadMessagesRead,
} from "./model.js";

const BODY_MAX = 1000;

function asBody(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, BODY_MAX);
}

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

export async function getUnreadCount(req, res) {
  const unread = await countUnreadMessages(userId(req));
  res.json({ unread });
}

export async function getThreads(req, res) {
  const uid = userId(req);
  const rows = await findMessageThreads(req.user);

  const threads = rows.map((row) => {
    const counterpartyIsBuyer = row.sellerId === uid;
    return {
      orderId: row.orderId,
      orderStatus: row.orderStatus,
      listingTitle: row.listingTitle ?? "",
      listingImage: row.listingImage ?? "",
      counterpartyName: (counterpartyIsBuyer ? row.buyerName : row.sellerName) ?? "Bechedaw member",
      counterpartyRole: counterpartyIsBuyer ? "buyer" : "seller",
      lastMessage: row.lastBody ?? "",
      lastSenderId: row.lastSenderId ?? "",
      lastAt: row.lastAt ?? null,
      unread: row.unread ?? 0,
    };
  });

  const unread = threads.reduce((sum, thread) => sum + thread.unread, 0);
  res.json({ data: threads, unread });
}

export async function getThreadMessages(req, res) {
  const order = await findOrderForParticipant(req.query.orderId, req.user);
  if (!order) return sendError(res, "INVALID_ID", "That order could not be found.");

  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 30, maxSize: 100 });
  const [rows, totalItems] = await findMessagesPage(String(order._id), skip, pageSize);
  const data = rows.reverse().map((m) => shapeMessage(m, userId(req)));
  res.json(paginate(data, { page, pageSize, totalItems }));
}

export async function sendMessage(req, res) {
  const order = await findOrderForParticipant(req.body?.orderId, req.user);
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

  const result = await insertMessage(doc);

  const recipientSeesOrderUrl = recipientId === order.buyerId
    ? `/orders/${String(order._id)}`
    : "/dashboard/seller?tab=orders";

  await notify({
    userId: String(recipientId),
    type: "order_status",
    title: "New message about your order",
    message: `${req.user.name} wrote about “${order.listingSnapshot?.title ?? "your order"}”.`,
    link: recipientSeesOrderUrl,
    email: isBuyer ? order.sellerEmail : order.buyerEmail,
  });

  res.status(201).json({ message: shapeMessage({ ...doc, _id: result.insertedId }, senderId) });
}

export async function markThreadRead(req, res) {
  const order = await findOrderForParticipant(req.body?.orderId, req.user);
  if (!order) return sendError(res, "INVALID_ID", "That order could not be found.");

  const result = await markThreadMessagesRead(String(order._id), userId(req));
  const unread = await countUnreadMessages(userId(req));
  res.json({ ok: true, marked: result.modifiedCount, unread });
}
