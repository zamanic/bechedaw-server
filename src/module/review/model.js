import { col, toObjectId } from "../../config/db.js";

/** Review database queries. */

export function findOrderByObjectId(_id) {
  return col("orders").findOne({ _id });
}

export function findReviewByOrder(orderObjectId) {
  return col("reviews").findOne({ orderId: orderObjectId });
}

export function insertReview(doc) {
  return col("reviews").insertOne(doc);
}

export async function findReviewsByFilter(filter, page, pageSize, skip, withAverage = false) {
  const ops = [
    col("reviews").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("reviews").countDocuments(filter),
  ];
  if (withAverage) {
    ops.push(col("reviews").aggregate([{ $match: filter }, { $group: { _id: null, avg: { $avg: "$rating" } } }]).toArray());
  }
  const [rows, totalItems, agg] = await Promise.all(ops);
  return { rows, totalItems, average: withAverage ? Number((agg?.[0]?.avg ?? 0).toFixed(2)) : undefined };
}

export function findReviewById(reviewObjectId) {
  return col("reviews").findOne({ _id: reviewObjectId });
}

export function deleteReviewById(reviewObjectId) {
  return col("reviews").deleteOne({ _id: reviewObjectId });
}

export function reviewObjectIdFromString(id) {
  return toObjectId(id);
}
