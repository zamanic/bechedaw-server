import { col, toObjectId } from "../../config/db.js";

/** Listing database queries (Mongo search/filter/sort/pagination in DB). */

export function findListings(filter, sort, skip, limit) {
  return col("listings").find(filter).sort(sort).skip(skip).limit(limit).toArray();
}

export function countListings(filter) {
  return col("listings").countDocuments(filter);
}

export function findListingByObjectId(_id) {
  return col("listings").findOne({ _id });
}

export function incrementListingViews(_id) {
  return col("listings").updateOne({ _id }, { $inc: { views: 1 } });
}

export function findSellerSummaryById(sellerId) {
  return col("users").findOne(
    { _id: toObjectId(sellerId) },
    { projection: { name: 1, image: 1, profileImage: 1, businessName: 1, sellerStatus: 1, createdAt: 1 } }
  );
}

export function findListingRatingSummary(listingIdObjectId) {
  return col("reviews")
    .aggregate([
      { $match: { listingId: listingIdObjectId } },
      { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
    ])
    .toArray();
}

export function findRecentListingReviews(listingIdObjectId, limit = 6) {
  return col("reviews").find({ listingId: listingIdObjectId }).sort({ createdAt: -1 }).limit(limit).toArray();
}

export function findCategoryByObjectId(_id, onlyActive = false) {
  const filter = onlyActive ? { _id, isActive: { $ne: false } } : { _id };
  return col("categories").findOne(filter);
}

export function insertListing(doc) {
  return col("listings").insertOne(doc);
}

export function countActiveOrdersForListing(_id) {
  return col("orders").countDocuments({ listingId: _id, status: { $in: ["confirmed", "shipped"] } });
}

export function updateListingById(_id, patch) {
  return col("listings").updateOne({ _id }, { $set: { ...patch, updatedAt: new Date() } });
}

export function findWatchersOfListing(listingIdStr) {
  return col("users")
    .find({ wishlist: listingIdStr }, { projection: { _id: 1, wishlistPriceMap: 1 } })
    .toArray();
}

export function countOrdersForListing(_id) {
  return col("orders").countDocuments({ listingId: _id });
}

export function deleteListingById(_id) {
  return col("listings").deleteOne({ _id });
}
