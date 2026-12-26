import { col, toObjectId } from "../../config/db.js";

/** MongoDB aggregation queries for analytics (Challenge 4). */

const DAY = 24 * 60 * 60 * 1000;
const dayKey = { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } };
const monthKey = { $dateToString: { format: "%Y-%m", date: "$createdAt" } };

export function sinceDays(days) {
  return new Date(Date.now() - days * DAY);
}

async function countByStatus(coll, filter = {}) {
  const rows = await col(coll)
    .aggregate([{ $match: filter }, { $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }])
    .toArray();
  return rows.map((r) => ({ status: r._id, count: r.count }));
}

export async function aggregateAdminAnalytics(window) {
  return Promise.all([
    col("users").countDocuments(),
    col("users").countDocuments({ role: "seller", sellerStatus: "approved" }),
    col("users").countDocuments({ role: "seller", sellerStatus: "pending" }),
    col("users").countDocuments({ isBanned: true }),
    col("listings").countDocuments({ status: "active", isDeleted: { $ne: true } }),
    col("listings").countDocuments({ status: "pending" }),
    col("listings").countDocuments({ isDeleted: { $ne: true } }),
    col("orders").countDocuments(),
    col("orders").aggregate([{ $match: { paymentStatus: "paid" } }, { $group: { _id: null, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } }]).toArray(),
    col("orders").aggregate([
      { $match: { createdAt: { $gte: window } } },
      {
        $facet: {
          byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }],
          revenueTrend: [{ $match: { paymentStatus: "paid" } }, { $group: { _id: dayKey, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } }, { $sort: { _id: 1 } }],
          monthly: [{ $match: { paymentStatus: "paid" } }, { $group: { _id: monthKey, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } }, { $sort: { _id: 1 } }],
          topSellers: [
            { $match: { paymentStatus: "paid" } },
            { $group: { _id: "$sellerId", name: { $first: "$sellerName" }, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } },
            { $sort: { revenue: -1 } },
            { $limit: 6 },
          ],
          avgOrderValue: [{ $group: { _id: null, avg: { $avg: "$amount" } } }],
        },
      },
    ]).toArray(),
    col("listings").aggregate([
      { $match: { isDeleted: { $ne: true } } },
      {
        $lookup: {
          from: "categories",
          localField: "categoryId",
          foreignField: "_id",
          as: "category",
        },
      },
      {
        $group: {
          _id: { $ifNull: [{ $arrayElemAt: ["$category.name", 0] }, "$categoryName"] },
          listings: { $sum: 1 },
          views: { $sum: "$views" },
          avgPrice: { $avg: "$price" },
        },
      },
      { $project: { listings: 1, views: 1, avgPrice: { $round: ["$avgPrice", 0] } } },
      { $sort: { listings: -1 } },
    ]).toArray(),
    col("listings").find({ isDeleted: { $ne: true } }, { projection: { title: 1, views: 1, price: 1, categoryName: 1 } }).sort({ views: -1 }).limit(6).toArray(),
    col("reviews").aggregate([{ $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } }]).toArray(),
    col("reports").countDocuments({ status: "pending" }),
  ]);
}

export async function aggregateSellerAnalytics(me, window) {
  const results = await Promise.all([
    col("listings").countDocuments({ sellerId: me, isDeleted: { $ne: true } }),
    col("listings").countDocuments({ sellerId: me, status: "active", isDeleted: { $ne: true } }),
    col("listings").countDocuments({ sellerId: me, status: "pending" }),
    col("listings").aggregate([{ $match: { sellerId: me } }, { $group: { _id: null, views: { $sum: "$views" } } }]).toArray(),
    col("orders").countDocuments({ sellerId: me }),
    col("orders").aggregate([{ $match: { sellerId: me, paymentStatus: "paid" } }, { $group: { _id: null, revenue: { $sum: "$amount" } } }]).toArray(),
    col("orders").aggregate([
      { $match: { sellerId: me, createdAt: { $gte: window } } },
      {
        $facet: {
          revenueTrend: [{ $match: { paymentStatus: "paid" } }, { $group: { _id: dayKey, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } }, { $sort: { _id: 1 } }],
          byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }],
          topBuyers: [{ $group: { _id: "$buyerId", name: { $first: "$buyerName" }, orders: { $sum: 1 }, spend: { $sum: "$amount" } } }, { $sort: { spend: -1 } }, { $limit: 5 }],
        },
      },
    ]).toArray(),
    countByStatus("orders", { sellerId: me }),
    col("reviews").aggregate([{ $match: { sellerId: me } }, { $group: { _id: null, avg: { $avg: "$rating" } } }]).toArray(),
    col("reviews").countDocuments({ sellerId: me }),
    col("listings").find({ sellerId: me, isDeleted: { $ne: true } }, { projection: { title: 1, views: 1, price: 1, status: 1 } }).sort({ views: -1 }).limit(6).toArray(),
  ]);
  return results;
}

export async function aggregateUserAnalytics(me, window) {
  return Promise.all([
    col("orders").countDocuments({ buyerId: me }),
    col("orders").aggregate([{ $match: { buyerId: me, paymentStatus: "paid" } }, { $group: { _id: null, spend: { $sum: "$amount" } } }]).toArray(),
    col("orders").aggregate([
      { $match: { buyerId: me, createdAt: { $gte: window } } },
      {
        $facet: {
          byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }],
          spendTrend: [{ $match: { paymentStatus: "paid" } }, { $group: { _id: dayKey, spend: { $sum: "$amount" }, orders: { $sum: 1 } } }, { $sort: { _id: 1 } }],
          monthly: [{ $match: { paymentStatus: "paid" } }, { $group: { _id: monthKey, spend: { $sum: "$amount" }, orders: { $sum: 1 } } }, { $sort: { _id: 1 } }],
          recent: [
            { $sort: { createdAt: -1 } },
            { $limit: 5 },
            { $project: { amount: 1, status: 1, paymentStatus: 1, createdAt: 1, title: "$listingSnapshot.title" } },
          ],
        },
      },
    ]).toArray(),
    col("users").aggregate([{ $match: { _id: toObjectId(me) } }, { $project: { wishlistCount: { $size: { $ifNull: ["$wishlist", []] } } } }]).toArray(),
    col("reviews").countDocuments({ buyerId: me }),
  ]);
}

/** Extra Challenge 4 aggregations (monthly trends, status mix, seller applications). */
export async function aggregateAdminExtra() {
  const sixMonthsAgo = new Date(Date.now() - 183 * DAY);
  const [listingStatus, monthlyOrders, monthlyListings, sellerAppFacets] = await Promise.all([
    col("listings")
      .aggregate([
        { $match: { isDeleted: { $ne: true } } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ])
      .toArray(),
    col("orders")
      .aggregate([
        { $match: { createdAt: { $gte: sixMonthsAgo } } },
        {
          $group: {
            _id: monthKey,
            orders: { $sum: 1 },
            revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] } },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .toArray(),
    col("listings")
      .aggregate([
        { $match: { isDeleted: { $ne: true }, createdAt: { $gte: sixMonthsAgo } } },
        { $group: { _id: monthKey, listings: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ])
      .toArray(),
    col("sellerApplications")
      .aggregate([
        {
          $facet: {
            byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { _id: 1 } }],
            monthly: [
              {
                $group: {
                  _id: monthKey,
                  submitted: { $sum: 1 },
                  approved: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } },
                  rejected: { $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] } },
                },
              },
              { $sort: { _id: 1 } },
            ],
          },
        },
      ])
      .toArray(),
  ]);

  const apps = sellerAppFacets[0] ?? { byStatus: [], monthly: [] };
  return {
    listingStatus,
    monthlyOrders,
    monthlyListings,
    sellerAppsByStatus: apps.byStatus ?? [],
    sellerAppsMonthly: apps.monthly ?? [],
  };
}

export async function aggregateSellerExtra(me) {
  const [listingStatus, monthlyRevenue] = await Promise.all([
    col("listings")
      .aggregate([
        { $match: { sellerId: me, isDeleted: { $ne: true } } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ])
      .toArray(),
    col("orders")
      .aggregate([
        { $match: { sellerId: me, paymentStatus: "paid" } },
        { $group: { _id: monthKey, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } },
        { $sort: { _id: 1 } },
        { $limit: 12 },
      ])
      .toArray(),
  ]);
  return { listingStatus, monthlyRevenue };
}
