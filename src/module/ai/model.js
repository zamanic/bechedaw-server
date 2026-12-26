import { col } from "../../config/db.js";

/** Candidate listing queries for the grounded assistant. */

const PROJECTION = { title: 1, price: 1, condition: 1, location: 1, categoryName: 1 };

export function findCandidateListings(filter, limit = 8) {
  return col("listings").find(filter, { projection: PROJECTION }).sort({ isFeatured: -1, views: -1 }).limit(limit).toArray();
}

export function findKeywordFallbackListings(base, keywordRx) {
  return col("listings").find({ ...base, $or: [{ title: keywordRx }, { tags: keywordRx }] }, { projection: PROJECTION }).limit(8).toArray();
}

export function findTrendingListings(base) {
  return col("listings").find(base, { projection: PROJECTION }).sort({ isFeatured: -1, views: -1 }).limit(6).toArray();
}
