import { sendError } from "../../../lib/errors.js";
import { readPagination, paginate } from "../../../lib/validate.js";
import { toObjectId } from "../../config/db.js";
import { userId } from "../../middleware/verifyToken.js";
import {
  findNotificationsPage,
  markAllNotificationsRead,
  markOneNotificationRead,
  countUnread,
  deleteNotificationById,
} from "./model.js";

function shape(n) {
  return {
    id: String(n._id),
    type: n.type,
    title: n.title,
    message: n.message,
    link: n.link ?? "",
    isRead: Boolean(n.isRead),
    createdAt: n.createdAt ?? null,
  };
}

export async function getNotifications(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 12 });
  const uid = userId(req);
  const filter = { userId: uid };
  if (String(req.query.unread) === "true") filter.isRead = false;

  const [rows, totalItems, unread] = await findNotificationsPage(filter, uid, skip, pageSize);
  res.json({ ...paginate(rows.map(shape), { page, pageSize, totalItems }), unread });
}

export async function markAllRead(req, res) {
  await markAllNotificationsRead(userId(req));
  res.json({ ok: true, unread: 0 });
}

export async function markOneRead(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That notification id is not valid.");

  const result = await markOneNotificationRead(_id, userId(req));
  if (!result.matchedCount) return sendError(res, "INVALID_ID", "Notification not found.");

  const unread = await countUnread(userId(req));
  res.json({ ok: true, unread });
}

export async function removeNotification(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That notification id is not valid.");

  await deleteNotificationById(_id, userId(req));
  res.json({ ok: true });
}
