import { col, toObjectId } from "../../config/db.js";

/** Order database queries. */

export function findOrderByFilter(filter) {
  return col("orders").findOne(filter);
}

export function findListingByObjectId(_id) {
  return col("listings").findOne({ _id });
}

export function findOrderIdempotency(idempotencyKey, buyerId) {
  return col("orders").findOne({ idempotencyKey, buyerId });
}

export function insertOrder(doc) {
  return col("orders").insertOne(doc);
}

export function findOrdersPage(filter, skip, pageSize) {
  return Promise.all([
    col("orders").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("orders").countDocuments(filter),
  ]);
}

export function findPaymentByOrderObjectId(_id) {
  return col("payments").findOne({ orderId: _id });
}

export function updateOrderById(_id, updateOps) {
  return col("orders").updateOne({ _id }, updateOps);
}

export function updatePaymentByOrder(_id, patch) {
  return col("payments").updateOne({ orderId: _id }, { $set: { ...patch, updatedAt: new Date() } });
}

export function findUserBriefById(id) {
  return col("users").findOne({ _id: toObjectId(id) }, { projection: { name: 1, email: 1 } });
}
