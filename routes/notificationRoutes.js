import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { readPagination, paginate } from "../lib/validate.js";
import { verifyToken, userId } from "../middleware/verifyToken.js";

/** /api/notifications — the signed-in user's own in-app feed. */

const router = Router();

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

/* GET /api/notifications — paginated feed + unread count */
router.get("/", verifyToken, async (req, res) => {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 12 });
  const filter = { userId: userId(req) };
  if (String(req.query.unread) === "true") filter.isRead = false;

  const [rows, totalItems, unread] = await Promise.all([
    col("notifications").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("notifications").countDocuments(filter),
    col("notifications").countDocuments({ userId: userId(req), isRead: false }),
  ]);

  res.json({ ...paginate(rows.map(shape), { page, pageSize, totalItems }), unread });
});

/* POST /api/notifications/read-all — clear the unread badge */
router.post("/read-all", verifyToken, async (req, res) => {
  await col("notifications").updateMany(
    { userId: userId(req), isRead: false },
    { $set: { isRead: true, readAt: new Date() } }
  );
  res.json({ ok: true, unread: 0 });
});

/* PATCH /api/notifications/:id/read — mark one read */
router.patch("/:id/read", verifyToken, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That notification id is not valid.");

  const result = await col("notifications").updateOne(
    { _id, userId: userId(req) },
    { $set: { isRead: true, readAt: new Date() } }
  );
  if (!result.matchedCount) return sendError(res, "INVALID_ID", "Notification not found.");

  const unread = await col("notifications").countDocuments({ userId: userId(req), isRead: false });
  res.json({ ok: true, unread });
});

/* DELETE /api/notifications/:id */
router.delete("/:id", verifyToken, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That notification id is not valid.");

  await col("notifications").deleteOne({ _id, userId: userId(req) });
  res.json({ ok: true });
});

export default router;
