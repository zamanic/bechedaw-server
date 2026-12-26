import { col, toObjectId } from "../../config/db.js";

/** Platform administration database queries. */

export function findUsersAdminPage(filter, skip, pageSize) {
  return Promise.all([
    col("users").find(filter, {
      projection: { name: 1, email: 1, image: 1, profileImage: 1, role: 1, sellerStatus: 1, isBanned: 1, createdAt: 1, businessName: 1 },
    }).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("users").countDocuments(filter),
  ]);
}

export function findUserFullById(_id) {
  return col("users").findOne({ _id }, { projection: { wishlist: 0 } });
}

export async function findUserActivityCounts(idStr) {
  const [listings, purchases, sales, spendAgg, reviewCount] = await Promise.all([
    col("listings").countDocuments({ sellerId: idStr }),
    col("orders").countDocuments({ buyerId: idStr }),
    col("orders").countDocuments({ sellerId: idStr }),
    col("orders").aggregate([{ $match: { buyerId: idStr, paymentStatus: "paid" } }, { $group: { _id: null, spend: { $sum: "$amount" } } }]).toArray(),
    col("reviews").countDocuments({ sellerId: idStr }),
  ]);
  return { listings, purchases, sales, spendAgg, reviewCount };
}

export function setUserBanned(_id, isBanned) {
  return col("users").updateOne({ _id }, { $set: { isBanned, updatedAt: new Date() } });
}

export function promoteUserToApprovedSeller(userDoc) {
  const _id = toObjectId(userDoc._id);
  const now = new Date();
  return Promise.all([
    col("users").updateOne({ _id }, { $set: { role: "seller", sellerStatus: "approved", updatedAt: now } }),
    col("sellerApplications").updateOne(
      { userId: String(_id) },
      {
        $set: {
          userId: String(_id),
          applicantName: userDoc.name,
          applicantEmail: userDoc.email,
          businessName: userDoc.businessName || userDoc.name,
          businessDescription: userDoc.businessDescription || "Promoted to seller by an administrator.",
          nidOrDocument: "/images/kyc/document.jpg",
          status: "approved",
          reviewNote: "Approved by administrator.",
          reviewedAt: now,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    ),
  ]);
}

export function findAdminOrdersPage(filter, skip, pageSize) {
  return Promise.all([
    col("orders").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("orders").countDocuments(filter),
  ]);
}

export function findRecentOrdersForUser(idStr, limit = 20) {
  return col("orders")
    .find({ $or: [{ buyerId: idStr }, { sellerId: idStr }] })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
}

export function findAdminListingsPage(filter, skip, pageSize, sort = { createdAt: -1 }) {
  return Promise.all([
    col("listings").find(filter).sort(sort).skip(skip).limit(pageSize).toArray(),
    col("listings").countDocuments(filter),
  ]);
}

export function findAdminReviewsPage(skip, pageSize) {
  return Promise.all([
    col("reviews").find({}).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("reviews").countDocuments(),
  ]);
}

export function deleteReviewAdmin(_id) {
  return col("reviews").deleteOne({ _id });
}
