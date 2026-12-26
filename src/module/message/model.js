import { col, toObjectId } from "../../config/db.js";

/** Order-scoped buyer↔seller message queries. */

export function findOrderForParticipant(orderId, user) {
  const _id = toObjectId(orderId);
  if (!_id) return Promise.resolve(null);
  const filter = user.role === "admin" ? { _id } : { _id, $or: [{ buyerId: user.id }, { sellerId: user.id }] };
  return col("orders").findOne(filter);
}

export function countUnreadMessages(uid) {
  return col("messages").countDocuments({ recipientId: uid, isRead: false });
}

export function findMessageThreads(user) {
  const uid = user.id;
  return col("orders")
    .aggregate([
      { $match: user.role === "admin" ? {} : { $or: [{ buyerId: uid }, { sellerId: uid }] } },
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
}

export function findMessagesPage(orderIdStr, skip, pageSize) {
  const filter = { orderId: orderIdStr };
  return Promise.all([
    col("messages").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("messages").countDocuments(filter),
  ]);
}

export function insertMessage(doc) {
  return col("messages").insertOne(doc);
}

export function markThreadMessagesRead(orderIdStr, recipientId) {
  return col("messages").updateMany(
    { orderId: orderIdStr, recipientId, isRead: false },
    { $set: { isRead: true, readAt: new Date() } }
  );
}
