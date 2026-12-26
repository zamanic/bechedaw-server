import { sendError } from "../../../lib/errors.js";
import { readPagination, paginate, escapeRegex } from "../../../lib/validate.js";
import { notify } from "../../../lib/notify.js";
import { toObjectId } from "../../config/db.js";
import { userId } from "../../middleware/verifyToken.js";
import {
  findUsersAdminPage,
  findUserFullById,
  findUserActivityCounts,
  setUserBanned,
  promoteUserToApprovedSeller,
  findAdminOrdersPage,
  findRecentOrdersForUser,
  findAdminListingsPage,
  findAdminReviewsPage,
  deleteReviewAdmin,
} from "./model.js";

export async function getAdminUsers(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 15 });
  const filter = {};

  const q = String(req.query.q ?? "").trim();
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: "i" };
    filter.$or = [{ name: rx }, { email: rx }, { businessName: rx }];
  }
  if (req.query.role) filter.role = String(req.query.role);
  if (req.query.sellerStatus) filter.sellerStatus = String(req.query.sellerStatus);
  if (String(req.query.banned) === "true") filter.isBanned = true;

  const [rows, totalItems] = await findUsersAdminPage(filter, skip, pageSize);

  res.json(
    paginate(
      rows.map((u) => ({
        id: String(u._id),
        name: u.name ?? "",
        email: u.email ?? "",
        image: u.profileImage || u.image || "",
        role: u.role ?? "user",
        sellerStatus: u.sellerStatus ?? null,
        isBanned: Boolean(u.isBanned),
        businessName: u.businessName ?? "",
        createdAt: u.createdAt ?? null,
      })),
      { page, pageSize, totalItems }
    )
  );
}

export async function getAdminUserById(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That user id is not valid.");

  const user = await findUserFullById(_id);
  if (!user) return sendError(res, "INVALID_ID", "User not found.");

  const idStr = String(_id);
  const [a, recentOrders] = await Promise.all([
    findUserActivityCounts(idStr),
    findRecentOrdersForUser(idStr, 20),
  ]);

  res.json({
    orders: recentOrders.map((o) => ({
      id: String(o._id),
      buyerId: o.buyerId,
      sellerId: o.sellerId,
      buyerName: o.buyerName ?? "",
      sellerName: o.sellerName ?? "",
      title: o.listingSnapshot?.title ?? "",
      amount: o.amount,
      status: o.status,
      paymentStatus: o.paymentStatus,
      createdAt: o.createdAt ?? null,
    })),
    user: {
      id: idStr,
      name: user.name ?? "",
      email: user.email ?? "",
      image: user.profileImage || user.image || "",
      role: user.role ?? "user",
      sellerStatus: user.sellerStatus ?? null,
      isBanned: Boolean(user.isBanned),
      phone: user.phone ?? "",
      address: user.address ?? "",
      businessName: user.businessName ?? "",
      businessDescription: user.businessDescription ?? "",
      createdAt: user.createdAt ?? null,
    },
    activity: {
      listings: a.listings,
      purchases: a.purchases,
      sales: a.sales,
      totalSpend: a.spendAgg[0]?.spend ?? 0,
      reviewsReceived: a.reviewCount,
    },
  });
}

export async function banUser(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That user id is not valid.");
  if (String(_id) === userId(req)) return sendError(res, "FORBIDDEN", "You cannot ban your own account.");

  const user = await findUserFullById(_id);
  if (!user) return sendError(res, "INVALID_ID", "User not found.");

  const isBanned = req.body?.isBanned !== undefined ? Boolean(req.body.isBanned) : !user.isBanned;
  await setUserBanned(_id, isBanned);

  if (isBanned) {
    await notify({
      userId: String(_id),
      type: "order_status",
      title: "Your account was suspended",
      message: "An administrator suspended this account. Contact support if you believe this is a mistake.",
      email: user.email,
    });
  }

  res.json({ ok: true, isBanned });
}

export async function promoteUser(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That user id is not valid.");

  const user = await findUserFullById(_id);
  if (!user) return sendError(res, "INVALID_ID", "User not found.");
  if (user.role === "admin") return sendError(res, "CONFLICT", "Administrators already have full access.");

  await promoteUserToApprovedSeller(user);

  await notify({
    userId: String(_id),
    type: "seller_approved",
    title: "You are now an approved seller",
    message: "An administrator approved your seller account. You can publish listings now.",
    link: "/dashboard/seller?tab=listings",
    email: user.email,
  });

  res.json({ ok: true, role: "seller", sellerStatus: "approved" });
}

export async function getAdminOrders(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 15 });
  const filter = {};
  if (req.query.status) filter.status = String(req.query.status);
  if (req.query.paymentStatus) filter.paymentStatus = String(req.query.paymentStatus);
  if (req.query.sellerId) filter.sellerId = String(req.query.sellerId);

  const q = String(req.query.q ?? "").trim();
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: "i" };
    const ors = [
      { buyerName: rx },
      { buyerEmail: rx },
      { sellerName: rx },
      { sellerEmail: rx },
      { "listingSnapshot.title": rx },
    ];
    const oid = toObjectId(q.replace(/^#/, ""));
    if (oid) ors.push({ _id: oid });
    filter.$or = ors;
  }

  const dateFrom = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
  const dateTo = req.query.dateTo ? new Date(`${String(req.query.dateTo)}T23:59:59.999Z`) : null;
  const createdAt = {};
  if (dateFrom && !Number.isNaN(dateFrom.getTime())) createdAt.$gte = dateFrom;
  if (dateTo && !Number.isNaN(dateTo.getTime())) createdAt.$lte = dateTo;
  if (Object.keys(createdAt).length) filter.createdAt = createdAt;

  const [rows, totalItems] = await findAdminOrdersPage(filter, skip, pageSize);

  res.json(
    paginate(
      rows.map((o) => ({
        id: String(o._id),
        buyerName: o.buyerName ?? "",
        buyerEmail: o.buyerEmail ?? "",
        sellerName: o.sellerName ?? "",
        title: o.listingSnapshot?.title ?? "",
        amount: o.amount,
        status: o.status,
        paymentStatus: o.paymentStatus,
        createdAt: o.createdAt ?? null,
      })),
      { page, pageSize, totalItems }
    )
  );
}

export async function getAdminListings(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 15 });
  const filter = {};

  if (req.query.status) filter.status = String(req.query.status);
  if (String(req.query.featured) === "true") filter.isFeatured = true;
  filter.isDeleted = String(req.query.deleted) === "true" ? true : { $ne: true };

  const q = String(req.query.q ?? "").trim();
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: "i" };
    filter.$or = [{ title: rx }, { sellerName: rx }, { categoryName: rx }];
  }

  if (req.query.sellerId) filter.sellerId = String(req.query.sellerId);

  const sorts = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    "price-asc": { price: 1 },
    "price-desc": { price: -1 },
    popular: { views: -1 },
  };
  const sort = sorts[String(req.query.sort)] ?? sorts.newest;
  const [rows, totalItems] = await findAdminListingsPage(filter, skip, pageSize, sort);

  res.json(
    paginate(
      rows.map((l) => ({
        id: String(l._id),
        title: l.title,
        description: l.description,
        images: l.images ?? [],
        image: l.images?.[0] ?? "",
        price: l.price,
        categoryId: l.categoryId ? String(l.categoryId) : "",
        categoryName: l.categoryName ?? "",
        categorySlug: l.categorySlug ?? "",
        condition: l.condition,
        location: l.location,
        tags: l.tags ?? [],
        specs: l.specs ?? {},
        status: l.status,
        isFeatured: Boolean(l.isFeatured),
        views: l.views ?? 0,
        sellerId: l.sellerId,
        sellerName: l.sellerName ?? "",
        sellerImage: l.sellerImage ?? "",
        isDeleted: Boolean(l.isDeleted),
        rejectionReason: l.rejectionReason ?? "",
        createdAt: l.createdAt ?? null,
        updatedAt: l.updatedAt ?? null,
      })),
      { page, pageSize, totalItems }
    )
  );
}

export async function getAdminReviews(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 15 });
  const [rows, totalItems] = await findAdminReviewsPage(skip, pageSize);

  res.json(
    paginate(
      rows.map((r) => ({
        id: String(r._id),
        rating: r.rating,
        comment: r.comment,
        buyerName: r.buyerName ?? "",
        listingId: r.listingId ? String(r.listingId) : "",
        createdAt: r.createdAt ?? null,
      })),
      { page, pageSize, totalItems }
    )
  );
}

export async function removeAdminReview(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That review id is not valid.");
  await deleteReviewAdmin(_id);
  res.json({ ok: true });
}
