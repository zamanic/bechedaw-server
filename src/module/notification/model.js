import { col, toObjectId } from "../../config/db.js";

/** Notification database queries. */

export function findNotificationsPage(filter, userIdStr, skip, pageSize) {
  return Promise.all([
    col("notifications").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("notifications").countDocuments(filter),
    col("notifications").countDocuments({ userId: userIdStr, isRead: false }),
  ]);
}

export function markAllNotificationsRead(userIdStr) {
  return col("notifications").updateMany(
    { userId: userIdStr, isRead: false },
    { $set: { isRead: true, readAt: new Date() } }
  );
}

export function markOneNotificationRead(_id, userIdStr) {
  return col("notifications").updateOne(
    { _id, userId: userIdStr },
    { $set: { isRead: true, readAt: new Date() } }
  );
}

export function countUnread(userIdStr) {
  return col("notifications").countDocuments({ userId: userIdStr, isRead: false });
}

export function deleteNotificationById(_id, userIdStr) {
  return col("notifications").deleteOne({ _id, userId: userIdStr });
}

export function notificationObjectId(id) {
  return toObjectId(id);
}
