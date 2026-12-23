import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { verifyToken, verifyAdmin, verifyApprovedSeller, userId } from "../middleware/verifyToken.js";

/**
 * /api/analytics — Challenge 4: every number is computed by MongoDB
 * aggregation server-side (`$facet` + `$group` + `$lookup` + `$project` +
 * `$sort`), never in the browser.
 *
 *   GET /api/analytics/admin   admin       platform-wide
 *   GET /api/analytics/seller  seller      the seller's own store
 *   GET /api/analytics/user    buyer       the buyer's own activity
 */

const router = Router();

const DAY = 24 * 60 * 60 * 1000;
const since = (days) => new Date(Date.now() - days * DAY);
const dayKey = { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } };
const monthKey = { $dateToString: { format: "%Y-%m", date: "$createdAt" } };

async function countByStatus(coll, filter = {}) {
  const rows = await col(coll)
    .aggregate([{ $match: filter }, { $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }])
    .toArray();
  return rows.map((r) => ({ status: r._id, count: r.count }));
}

/* ------------------------------------------------------------------ */
/* Admin — the whole platform                                          */
/* ------------------------------------------------------------------ */
router.get("/admin", verifyAdmin, async (req, res) => {
  const window = since(Number(req.query.days) || 30);

  const [
    usersTotal,
    sellersApproved,
    sellersPending,
    bannedUsers,
    listingsActive,
    listingsPending,
    listingsTotal,
    ordersTotal,
    revenueAgg,
    orderFacets,
    categoryBreakdown,
    topViewed,
    recentReviews,
  ] = await Promise.all([
    col("user").countDocuments(),
    col("user").countDocuments({ role: "seller", sellerStatus: "approved" }),
    col("user").countDocuments({ role: "seller", sellerStatus: "pending" }),
    col("user").countDocuments({ isBanned: true }),
    col("listings").countDocuments({ status: "active", isDeleted: { $ne: true } }),
    col("listings").countDocuments({ status: "pending" }),
    col("listings").countDocuments({ isDeleted: { $ne: true } }),
    col("orders").countDocuments(),
    col("orders")
      .aggregate([{ $match: { paymentStatus: "paid" } }, { $group: { _id: null, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } }])
      .toArray(),
    col("orders")
      .aggregate([
        { $match: { createdAt: { $gte: window } } },
        {
          $facet: {
            byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }],
            revenueTrend: [
              { $match: { paymentStatus: "paid" } },
              { $group: { _id: dayKey, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            monthly: [
              { $match: { paymentStatus: "paid" } },
              { $group: { _id: monthKey, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            topSellers: [
              { $match: { paymentStatus: "paid" } },
              {
                $group: {
                  _id: "$sellerId",
                  name: { $first: "$sellerName" },
                  revenue: { $sum: "$amount" },
                  orders: { $sum: 1 },
                },
              },
              { $sort: { revenue: -1 } },
              { $limit: 6 },
            ],
            avgOrderValue: [{ $group: { _id: null, avg: { $avg: "$amount" } } }],
          },
        },
      ])
      .toArray(),
    col("listings")
      .aggregate([
        { $match: { isDeleted: { $ne: true } } },
        {
          $group: {
            _id: "$categoryName",
            listings: { $sum: 1 },
            views: { $sum: "$views" },
            avgPrice: { $avg: "$price" },
          },
        },
        { $project: { listings: 1, views: 1, avgPrice: { $round: ["$avgPrice", 0] } } },
        { $sort: { listings: -1 } },
      ])
      .toArray(),
    col("listings")
      .find({ isDeleted: { $ne: true } }, { projection: { title: 1, views: 1, price: 1, categoryName: 1 } })
      .sort({ views: -1 })
      .limit(6)
      .toArray(),
    col("reviews")
      .aggregate([
        { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
      ])
      .toArray(),
  ]);

  const f = orderFacets[0] ?? {};
  const revenue = revenueAgg[0] ?? { revenue: 0, orders: 0 };
  const reviews = recentReviews[0] ?? { avg: 0, count: 0 };

  res.json({
    scope: "admin",
    generatedAt: new Date().toISOString(),
    totals: {
      users: usersTotal,
      sellersApproved,
      sellersPending,
      bannedUsers,
      listingsTotal,
      listingsActive,
      listingsPending,
      orders: ordersTotal,
      paidOrders: revenue.orders ?? 0,
      revenue: revenue.revenue ?? 0,
      avgOrderValue: Math.round(f.avgOrderValue?.[0]?.avg ?? 0),
      avgRating: Number((reviews.avg ?? 0).toFixed(2)),
      reviewCount: reviews.count ?? 0,
    },
    ordersByStatus: (f.byStatus ?? []).map((r) => ({ status: r._id, count: r.count })),
    revenueTrend: (f.revenueTrend ?? []).map((r) => ({ date: r._id, revenue: r.revenue, orders: r.orders })),
    monthly: (f.monthly ?? []).map((r) => ({ month: r._id, revenue: r.revenue, orders: r.orders })),
    topSellers: (f.topSellers ?? []).map((r) => ({ sellerId: r._id, name: r.name, revenue: r.revenue, orders: r.orders })),
    categoryBreakdown: categoryBreakdown.map((c) => ({
      category: c._id || "Uncategorised",
      listings: c.listings,
      views: c.views,
      avgPrice: c.avgPrice,
    })),
    topViewed: topViewed.map((l) => ({
      id: String(l._id),
      title: l.title,
      views: l.views ?? 0,
      price: l.price,
      categoryName: l.categoryName ?? "",
    })),
  });
});

/* ------------------------------------------------------------------ */
/* Seller — one storefront                                             */
/* ------------------------------------------------------------------ */
router.get("/seller", verifyApprovedSeller, async (req, res) => {
  const me = userId(req);
  const window = since(Number(req.query.days) || 30);

  const [
    listingsTotal,
    listingsActive,
    listingsPending,
    viewsAgg,
    orderCount,
    revenueAgg,
    facets,
    statusCounts,
    ratingAgg,
    reviewCount,
  ] = await Promise.all([
    col("listings").countDocuments({ sellerId: me, isDeleted: { $ne: true } }),
    col("listings").countDocuments({ sellerId: me, status: "active", isDeleted: { $ne: true } }),
    col("listings").countDocuments({ sellerId: me, status: "pending" }),
    col("listings").aggregate([{ $match: { sellerId: me } }, { $group: { _id: null, views: { $sum: "$views" } } }]).toArray(),
    col("orders").countDocuments({ sellerId: me }),
    col("orders")
      .aggregate([{ $match: { sellerId: me, paymentStatus: "paid" } }, { $group: { _id: null, revenue: { $sum: "$amount" } } }])
      .toArray(),
    col("orders")
      .aggregate([
        { $match: { sellerId: me, createdAt: { $gte: window } } },
        {
          $facet: {
            revenueTrend: [
              { $match: { paymentStatus: "paid" } },
              { $group: { _id: dayKey, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }],
            topBuyers: [
              { $group: { _id: "$buyerId", name: { $first: "$buyerName" }, orders: { $sum: 1 }, spend: { $sum: "$amount" } } },
              { $sort: { spend: -1 } },
              { $limit: 5 },
            ],
          },
        },
      ])
      .toArray(),
    countByStatus("orders", { sellerId: me }),
    col("reviews").aggregate([{ $match: { sellerId: me } }, { $group: { _id: null, avg: { $avg: "$rating" } } }]).toArray(),
    col("reviews").countDocuments({ sellerId: me }),
  ]);

  const myListings = await col("listings")
    .find({ sellerId: me, isDeleted: { $ne: true } }, { projection: { title: 1, views: 1, price: 1, status: 1 } })
    .sort({ views: -1 })
    .limit(6)
    .toArray();

  const f = facets[0] ?? {};

  res.json({
    scope: "seller",
    generatedAt: new Date().toISOString(),
    totals: {
      listingsTotal,
      listingsActive,
      listingsPending,
      totalViews: viewsAgg[0]?.views ?? 0,
      orders: orderCount,
      revenue: revenueAgg[0]?.revenue ?? 0,
      avgRating: Number((ratingAgg[0]?.avg ?? 0).toFixed(2)),
      reviewCount,
    },
    ordersByStatus: (f.byStatus ?? []).map((r) => ({ status: r._id, count: r.count })),
    revenueTrend: (f.revenueTrend ?? []).map((r) => ({ date: r._id, revenue: r.revenue, orders: r.orders })),
    topBuyers: (f.topBuyers ?? []).map((r) => ({ buyerId: r._id, name: r.name, orders: r.orders, spend: r.spend })),
    statusCounts,
    topListings: myListings.map((l) => ({
      id: String(l._id),
      title: l.title,
      views: l.views ?? 0,
      price: l.price,
      status: l.status,
    })),
  });
});

/* ------------------------------------------------------------------ */
/* Buyer — my own spending                                             */
/* ------------------------------------------------------------------ */
router.get("/user", verifyToken, async (req, res) => {
  const me = userId(req);
  const window = since(Number(req.query.days) || 180);

  const [orderCount, spendAgg, facets, wishlistAgg, reviewCount] = await Promise.all([
    col("orders").countDocuments({ buyerId: me }),
    col("orders")
      .aggregate([{ $match: { buyerId: me, paymentStatus: "paid" } }, { $group: { _id: null, spend: { $sum: "$amount" } } }])
      .toArray(),
    col("orders")
      .aggregate([
        { $match: { buyerId: me, createdAt: { $gte: window } } },
        {
          $facet: {
            byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }],
            spendTrend: [
              { $match: { paymentStatus: "paid" } },
              { $group: { _id: dayKey, spend: { $sum: "$amount" }, orders: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            monthly: [
              { $match: { paymentStatus: "paid" } },
              { $group: { _id: monthKey, spend: { $sum: "$amount" }, orders: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            recent: [
              { $sort: { createdAt: -1 } },
              { $limit: 5 },
              {
                $project: {
                  amount: 1,
                  status: 1,
                  paymentStatus: 1,
                  createdAt: 1,
                  title: "$listingSnapshot.title",
                },
              },
            ],
          },
        },
      ])
      .toArray(),
    col("user").aggregate([{ $match: { _id: toObjectId(me) } }, { $project: { wishlistCount: { $size: { $ifNull: ["$wishlist", []] } } } }]).toArray(),
    col("reviews").countDocuments({ buyerId: me }),
  ]);

  const f = facets[0] ?? {};

  res.json({
    scope: "user",
    generatedAt: new Date().toISOString(),
    totals: {
      orders: orderCount,
      totalSpend: spendAgg[0]?.spend ?? 0,
      reviewsWritten: reviewCount,
      wishlistCount: wishlistAgg[0]?.wishlistCount ?? 0,
    },
    ordersByStatus: (f.byStatus ?? []).map((r) => ({ status: r._id, count: r.count })),
    spendTrend: (f.spendTrend ?? []).map((r) => ({ date: r._id, spend: r.spend, orders: r.orders })),
    monthly: (f.monthly ?? []).map((r) => ({ month: r._id, spend: r.spend, orders: r.orders })),
    recentOrders: (f.recent ?? []).map((r) => ({
      id: String(r._id),
      title: r.title ?? "",
      amount: r.amount,
      status: r.status,
      paymentStatus: r.paymentStatus,
      createdAt: r.createdAt,
    })),
  });
});

export default router;
