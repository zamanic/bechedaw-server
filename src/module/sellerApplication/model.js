import { col, toObjectId } from "../../config/db.js";

/** Seller application database queries. */

export function upsertUserApplication(userIdStr, fields) {
  return col("sellerApplications").updateOne(
    { userId: userIdStr },
    { $set: fields, $setOnInsert: { createdAt: new Date() } },
    { upsert: true }
  );
}

export function updateUserByObjectId(userObjectId, patch) {
  return col("users").updateOne({ _id: userObjectId }, { $set: { ...patch, updatedAt: new Date() } });
}

export function findAdminUsers() {
  return col("users").find({ role: "admin" }, { projection: { _id: 1, email: 1 } }).toArray();
}

export function findApplicationByUserId(userIdStr) {
  return col("sellerApplications").findOne({ userId: userIdStr });
}

export function findApplicationById(_id) {
  return col("sellerApplications").findOne({ _id });
}

export function findApplicationsPage(filter, skip, pageSize) {
  return Promise.all([
    col("sellerApplications").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("sellerApplications").countDocuments(filter),
  ]);
}

export function findUsersByIds(ids) {
  const objectIds = ids.map(toObjectId).filter(Boolean);
  if (!objectIds.length) return Promise.resolve([]);
  return col("users").find({ _id: { $in: objectIds } }, { projection: { name: 1, email: 1 } }).toArray();
}

export function updateApplicationById(_id, patch) {
  return col("sellerApplications").updateOne({ _id }, { $set: { ...patch, updatedAt: new Date() } });
}
