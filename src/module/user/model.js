import { col, toObjectId } from "../../config/db.js";

/** User & wishlist database queries — no req/res in this file. */

export const PUBLIC_USER_FIELDS = {
  name: 1, email: 1, image: 1, profileImage: 1, role: 1, sellerStatus: 1,
  businessName: 1, businessDescription: 1, createdAt: 1,
};

export const ME_FIELDS = {
  ...PUBLIC_USER_FIELDS,
  phone: 1, address: 1, wishlist: 1, wishlistPriceMap: 1, isBanned: 1,
};

export function findUserById(id, projection = ME_FIELDS) {
  const _id = toObjectId(id);
  if (!_id) return Promise.resolve(null);
  return col("users").findOne({ _id }, { projection });
}

export async function updateUserById(id, patch) {
  const _id = toObjectId(id);
  if (!_id) return;
  await col("users").updateOne({ _id }, { $set: { ...patch, updatedAt: new Date() } });
}

export async function findWishlistListings(ids) {
  const objectIds = ids.map(toObjectId).filter(Boolean);
  if (!objectIds.length) return [];
  return col("listings")
    .find(
      { _id: { $in: objectIds }, isDeleted: { $ne: true } },
      { projection: { title: 1, images: 1, price: 1, condition: 1, location: 1, status: 1, categoryName: 1, sellerId: 1 } }
    )
    .toArray();
}

export function findListingPriceById(listingId) {
  const _id = toObjectId(listingId);
  if (!_id) return Promise.resolve(null);
  return col("listings").findOne({ _id, isDeleted: { $ne: true } }, { projection: { price: 1 } });
}

export function addWishlistEntry(userId, listingId, price) {
  return col("users").updateOne(
    { _id: toObjectId(userId) },
    {
      $addToSet: { wishlist: String(listingId) },
      $set: { [`wishlistPriceMap.${String(listingId)}`]: price, updatedAt: new Date() },
    }
  );
}

export function removeWishlistEntry(userId, listingId) {
  const id = String(listingId);
  return col("users").updateOne(
    { _id: toObjectId(userId) },
    { $pull: { wishlist: id }, $unset: { [`wishlistPriceMap.${id}`]: "" }, $set: { updatedAt: new Date() } }
  );
}

export function findApprovedSellerById(id) {
  const _id = toObjectId(id);
  if (!_id) return Promise.resolve(null);
  return col("users").findOne(
    { _id, role: "seller", sellerStatus: "approved" },
    { projection: PUBLIC_USER_FIELDS }
  );
}

export function findSellerListingsForStorefront(sellerId) {
  return col("listings")
    .find(
      { sellerId: String(sellerId), status: "active", isDeleted: { $ne: true } },
      { projection: { title: 1, images: 1, price: 1, condition: 1, location: 1, views: 1, categoryName: 1, isFeatured: 1 } }
    )
    .sort({ createdAt: -1 })
    .limit(24)
    .toArray();
}

export async function aggregateSellerRating(sellerId) {
  const rows = await col("reviews")
    .aggregate([
      { $match: { sellerId: String(sellerId) } },
      { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
    ])
    .toArray();
  return rows[0] ?? { avg: 0, count: 0 };
}
