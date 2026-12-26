import { col, toObjectId } from "../../config/db.js";

/** Listing report database queries. */

export function findReportableListing(idStr) {
  const _id = toObjectId(idStr);
  if (!_id) return Promise.resolve(null);
  return col("listings").findOne({ _id, isDeleted: { $ne: true } }, { projection: { title: 1, images: 1, sellerId: 1 } });
}

export function findPendingReportByUser(listingObjectId, reporterId) {
  return col("reports").findOne({ listingId: listingObjectId, reporterId, status: "pending" });
}

export function insertReport(doc) {
  return col("reports").insertOne(doc);
}

export function findReportsPage(filter, skip, pageSize) {
  return Promise.all([
    col("reports").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("reports").countDocuments(filter),
    col("reports").countDocuments({ status: "pending" }),
  ]);
}

export function findReportById(_id) {
  return col("reports").findOne({ _id });
}

export function updateReportStatus(_id, patch) {
  return col("reports").updateOne({ _id }, { $set: { ...patch, updatedAt: new Date() } });
}

export function findAdminRecipients() {
  return col("users").find({ role: "admin" }, { projection: { _id: 1, email: 1 } }).toArray();
}
