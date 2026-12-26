import { userId } from "../../middleware/verifyToken.js";
import {
  sinceDays,
  aggregateAdminAnalytics,
  aggregateSellerAnalytics,
  aggregateUserAnalytics,
  aggregateAdminExtra,
  aggregateSellerExtra,
} from "./model.js";

const statusCount = (rows, key) => rows.find((r) => r._id === key)?.count ?? 0;

export async function getAdminAnalytics(req, res) {
  const window = sinceDays(Number(req.query.days) || 30);
  const [
    usersTotal, sellersApproved, sellersPending, bannedUsers, listingsActive, listingsPending,
    listingsTotal, ordersTotal, revenueAgg, orderFacets, categoryBreakdown, topViewed, recentReviews, pendingReports,
  ] = await aggregateAdminAnalytics(window);

  const extra = await aggregateAdminExtra();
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
      listingsSold: statusCount(extra.listingStatus, "sold"),
      pendingSellerApplications: statusCount(extra.sellerAppsByStatus, "pending"),
      orders: ordersTotal,
      paidOrders: revenue.orders ?? 0,
      revenue: revenue.revenue ?? 0,
      avgOrderValue: Math.round(f.avgOrderValue?.[0]?.avg ?? 0),
      avgRating: Number((reviews.avg ?? 0).toFixed(2)),
      reviewCount: reviews.count ?? 0,
      pendingReports: pendingReports ?? 0,
    },
    ordersByStatus: (f.byStatus ?? []).map((r) => ({ status: r._id, count: r.count })),
    revenueTrend: (f.revenueTrend ?? []).map((r) => ({ date: r._id, revenue: r.revenue, orders: r.orders })),
    monthly: (f.monthly ?? []).map((r) => ({ month: r._id, revenue: r.revenue, orders: r.orders })),
    monthlyOrders: extra.monthlyOrders.map((r) => ({ month: r._id, orders: r.orders, revenue: r.revenue })),
    monthlyListings: extra.monthlyListings.map((r) => ({ month: r._id, listings: r.listings })),
    listingsByStatus: extra.listingStatus.map((r) => ({ status: r._id, count: r.count })),
    sellerApplications: {
      byStatus: extra.sellerAppsByStatus.map((r) => ({ status: r._id, count: r.count })),
      monthly: extra.sellerAppsMonthly.map((r) => ({
        month: r._id,
        submitted: r.submitted,
        approved: r.approved,
        rejected: r.rejected,
      })),
    },
    topSellers: (f.topSellers ?? []).map((r) => ({ sellerId: r._id, name: r.name, revenue: r.revenue, orders: r.orders })),
    categoryBreakdown: categoryBreakdown.map((c) => ({ category: c._id || "Uncategorised", listings: c.listings, views: c.views, avgPrice: c.avgPrice })),
    topViewed: topViewed.map((l) => ({ id: String(l._id), title: l.title, views: l.views ?? 0, price: l.price, categoryName: l.categoryName ?? "" })),
  });
}

export async function getSellerAnalytics(req, res) {
  const me = userId(req);
  const window = sinceDays(Number(req.query.days) || 30);
  const [
    listingsTotal, listingsActive, listingsPending, viewsAgg, orderCount, revenueAgg, facets,
    statusCounts, ratingAgg, reviewCount, myListings,
  ] = await aggregateSellerAnalytics(me, window);

  const extra = await aggregateSellerExtra(me);
  const f = facets[0] ?? {};
  res.json({
    scope: "seller",
    generatedAt: new Date().toISOString(),
    totals: {
      listingsTotal,
      listingsActive,
      listingsPending,
      listingsSold: statusCount(extra.listingStatus, "sold"),
      pendingShipments: statusCounts.find((r) => r.status === "confirmed")?.count ?? 0,
      totalViews: viewsAgg[0]?.views ?? 0,
      orders: orderCount,
      revenue: revenueAgg[0]?.revenue ?? 0,
      avgRating: Number((ratingAgg[0]?.avg ?? 0).toFixed(2)),
      reviewCount,
    },
    listingsByStatus: extra.listingStatus.map((r) => ({ status: r._id, count: r.count })),
    monthlyRevenue: extra.monthlyRevenue.map((r) => ({ month: r._id, revenue: r.revenue, orders: r.orders })),
    ordersByStatus: (f.byStatus ?? []).map((r) => ({ status: r._id, count: r.count })),
    revenueTrend: (f.revenueTrend ?? []).map((r) => ({ date: r._id, revenue: r.revenue, orders: r.orders })),
    topBuyers: (f.topBuyers ?? []).map((r) => ({ buyerId: r._id, name: r.name, orders: r.orders, spend: r.spend })),
    statusCounts,
    topListings: myListings.map((l) => ({ id: String(l._id), title: l.title, views: l.views ?? 0, price: l.price, status: l.status })),
  });
}

export async function getUserAnalytics(req, res) {
  const me = userId(req);
  const window = sinceDays(Number(req.query.days) || 180);
  const [orderCount, spendAgg, facets, wishlistAgg, reviewCount] = await aggregateUserAnalytics(me, window);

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
}
