import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { validateListing, escapeRegex, readPagination, paginate } from "../lib/validate.js";
import { verifyToken, verifyAdmin, verifyApprovedSeller, userId } from "../middleware/verifyToken.js";
import { notify } from "../lib/notify.js";

/**
 * /api/listings — Challenge 2: ALL search / filter / sort / pagination runs in
 * MongoDB. Never on the frontend.
 */

const router = Router();

const SORTS = {
  "price-asc": { price: 1 },
  "price-desc": { price: -1 },
  newest: { createdAt: -1 },
  popular: { views: -1 },
};

function shape(l, { owner = false } = {}) {
  const base = {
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
    createdAt: l.createdAt ?? null,
    updatedAt: l.updatedAt ?? null,
  };
  if (owner) {
    base.isDeleted = Boolean(l.isDeleted);
    base.rejectionReason = l.rejectionReason ?? "";
  }
  return base;
}

/** Build the Mongo filter from query params (Challenge 2). */
function buildFilter(query, { publicOnly = true } = {}) {
  const filter = {};
  if (publicOnly) {
    filter.status = "active";
    filter.isDeleted = { $ne: true };
  }

  const q = String(query.q ?? "").trim();
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: "i" };
    filter.$or = [{ title: rx }, { description: rx }, { tags: rx }];
  }

  const category = String(query.category ?? "").trim();
  if (category) {
    const cid = toObjectId(category);
    if (cid) filter.categoryId = cid;
    else filter.categorySlug = category;
  }

  const priceMin = Number(query.priceMin);
  const priceMax = Number(query.priceMax);
  if (Number.isFinite(priceMin) || Number.isFinite(priceMax)) {
    filter.price = {};
    if (Number.isFinite(priceMin)) filter.price.$gte = priceMin;
    if (Number.isFinite(priceMax)) filter.price.$lte = priceMax;
  }

  if (query.condition) filter.condition = String(query.condition);
  if (query.location) filter.location = { $regex: escapeRegex(String(query.location)), $options: "i" };
  if (String(query.featured) === "true") filter.isFeatured = true;

  return filter;
}

/* GET /api/listings — public browse (search, filter, sort, pagination) */
router.get("/", async (req, res) => {
  const filter = buildFilter(req.query, { publicOnly: true });
  const { page, pageSize, skip } = readPagination(req.query);
  const sort = SORTS[String(req.query.sort)] ?? SORTS.newest;

  const [rows, totalItems] = await Promise.all([
    col("listings").find(filter).sort(sort).skip(skip).limit(pageSize).toArray(),
    col("listings").countDocuments(filter),
  ]);

  res.json(paginate(rows.map((l) => shape(l)), { page, pageSize, totalItems }));
});

/* GET /api/listings/seller/me — seller's own inventory (before /:id) */
router.get("/seller/me", verifyApprovedSeller, async (req, res) => {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 20 });
  const filter = { sellerId: userId(req), isDeleted: { $ne: true } };
  if (req.query.status) filter.status = String(req.query.status);

  const [rows, totalItems] = await Promise.all([
    col("listings").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("listings").countDocuments(filter),
  ]);
  res.json(paginate(rows.map((l) => shape(l, { owner: true })), { page, pageSize, totalItems }));
});

/* GET /api/listings/:id — public detail (+ views $inc) */
router.get("/:id", async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await col("listings").findOne({ _id });
  if (!listing || listing.isDeleted) return sendError(res, "INVALID_ID", "Listing not found.");

  // Owner / admin preview of a non-active listing.
  let viewer = null;
  const header = req.headers.authorization || "";
  if (header.startsWith("Bearer ")) {
    try {
      const { verifyToken: vt } = await import("../middleware/verifyToken.js");
      await new Promise((resolve) => vt(req, res, resolve));
      viewer = req.user ?? null;
    } catch {
      viewer = null;
    }
  }

  const isOwner = viewer && viewer.id === listing.sellerId;
  const isAdmin = viewer && viewer.role === "admin";
  if (listing.status !== "active" && !isOwner && !isAdmin) {
    return sendError(res, "INVALID_ID", "This listing is not available.");
  }

  // Views only count for public, non-owner visits.
  if (listing.status === "active" && !isOwner) {
    await col("listings").updateOne({ _id }, { $inc: { views: 1 } });
    listing.views = (listing.views ?? 0) + 1;
  }

  const [seller, ratingAgg, reviews] = await Promise.all([
    col("user").findOne(
      { _id: toObjectId(listing.sellerId) },
      { projection: { name: 1, image: 1, profileImage: 1, businessName: 1, sellerStatus: 1, createdAt: 1 } }
    ),
    col("reviews")
      .aggregate([{ $match: { listingId: _id } }, { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } }])
      .toArray(),
    col("reviews").find({ listingId: _id }).sort({ createdAt: -1 }).limit(6).toArray(),
  ]);

  const rating = ratingAgg[0] ?? { avg: 0, count: 0 };

  res.json({
    listing: shape(listing, { owner: isOwner || isAdmin }),
    seller: seller
      ? {
          id: String(seller._id),
          name: seller.name ?? "",
          image: seller.profileImage || seller.image || "",
          businessName: seller.businessName ?? "",
          verified: seller.sellerStatus === "approved",
          memberSince: seller.createdAt ?? null,
        }
      : null,
    rating: { average: Number((rating.avg ?? 0).toFixed(2)), count: rating.count ?? 0 },
    reviews: reviews.map((r) => ({
      id: String(r._id),
      rating: r.rating,
      comment: r.comment,
      createdAt: r.createdAt,
    })),
  });
});

/* POST /api/listings — approved seller creates a pending listing (BINV-001) */
router.post("/", verifyApprovedSeller, async (req, res) => {
  const { error, value } = validateListing(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  const categoryId = toObjectId(value.categoryId);
  if (!categoryId) return sendError(res, "VALIDATION", "Choose a valid category.");
  const category = await col("categories").findOne({ _id: categoryId, isActive: { $ne: false } });
  if (!category) return sendError(res, "VALIDATION", "That category does not exist.");

  const now = new Date();
  const doc = {
    title: value.title,
    description: value.description,
    images: value.images,
    price: value.price,
    categoryId: category._id,
    categoryName: category.name,
    categorySlug: category.slug,
    condition: value.condition,
    location: value.location,
    tags: value.tags,
    specs: value.specs,
    sellerId: userId(req),
    sellerName: req.user.name,
    sellerImage: req.user.image,
    status: "pending",
    isFeatured: false,
    isDeleted: false,
    views: 0,
    createdAt: now,
    updatedAt: now,
  };

  const result = await col("listings").insertOne(doc);
  res.status(201).json({ listing: shape({ ...doc, _id: result.insertedId }, { owner: true }) });
});

/* PATCH /api/listings/:id — owner or admin */
router.patch("/:id", verifyToken, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await col("listings").findOne({ _id });
  if (!listing) return sendError(res, "INVALID_ID", "Listing not found.");

  const isOwner = listing.sellerId === req.user.id;
  const isAdmin = req.user.role === "admin";
  if (!isOwner && !isAdmin) return sendError(res, "FORBIDDEN", "You cannot edit this listing.");

  const { error, value } = validateListing(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  // Price lock while live orders exist (BINV-008).
  if (Number(value.price) !== Number(listing.price)) {
    const locked = await col("orders").countDocuments({
      listingId: _id,
      status: { $in: ["confirmed", "shipped"] },
    });
    if (locked > 0) {
      return sendError(res, "CONFLICT", "This listing has paid orders in progress, so its price is locked.");
    }
  }

  const categoryId = toObjectId(value.categoryId);
  const category = categoryId ? await col("categories").findOne({ _id: categoryId }) : null;
  if (!category) return sendError(res, "VALIDATION", "Choose a valid category.");

  const patch = {
    ...value,
    categoryId: category._id,
    categoryName: category.name,
    categorySlug: category.slug,
    updatedAt: new Date(),
  };
  // An edited listing re-enters moderation unless an admin is editing.
  if (!isAdmin) {
    patch.status = "pending";
    patch.rejectionReason = "";
  }

  await col("listings").updateOne({ _id }, { $set: patch });

  // Price-drop alert to anyone watching this listing.
  if (Number(value.price) < Number(listing.price)) {
    const watchers = await col("user")
      .find({ wishlist: String(_id) }, { projection: { _id: 1, wishlistPriceMap: 1 } })
      .toArray();
    await Promise.all(
      watchers.map((w) => {
        const saved = Number(w.wishlistPriceMap?.[String(_id)]);
        if (!(Number.isFinite(saved) && saved > value.price)) return null;
        return notify({
          userId: String(w._id),
          type: "price_drop",
          title: "Price dropped on a saved item",
          message: `${value.title} is now BDT ${Number(value.price).toLocaleString("en-US")} (was BDT ${saved.toLocaleString("en-US")}).`,
          link: `/listings/${_id}`,
        });
      })
    );
  }

  const updated = await col("listings").findOne({ _id });
  res.json({ listing: shape(updated, { owner: isOwner || isAdmin }) });
});

/* DELETE /api/listings/:id — soft-delete when orders exist (BINV-008) */
router.delete("/:id", verifyToken, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await col("listings").findOne({ _id });
  if (!listing) return sendError(res, "INVALID_ID", "Listing not found.");

  const isOwner = listing.sellerId === req.user.id;
  const isAdmin = req.user.role === "admin";
  if (!isOwner && !isAdmin) return sendError(res, "FORBIDDEN", "You cannot delete this listing.");

  const orders = await col("orders").countDocuments({ listingId: _id });
  if (orders > 0) {
    await col("listings").updateOne({ _id }, { $set: { isDeleted: true, status: "sold", updatedAt: new Date() } });
    return res.json({ ok: true, softDeleted: true });
  }
  await col("listings").deleteOne({ _id });
  res.json({ ok: true, softDeleted: false });
});

/* PATCH /api/listings/:id/approve — admin moderation */
router.patch("/:id/approve", verifyAdmin, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const approve = req.body?.approve !== false;
  const listing = await col("listings").findOne({ _id });
  if (!listing) return sendError(res, "INVALID_ID", "Listing not found.");

  const status = approve ? "active" : "rejected";
  const rejectionReason = approve ? "" : String(req.body?.reason ?? "Does not meet marketplace guidelines.").slice(0, 200);

  await col("listings").updateOne({ _id }, { $set: { status, rejectionReason, updatedAt: new Date() } });

  await notify({
    userId: listing.sellerId,
    type: approve ? "listing_approved" : "listing_rejected",
    title: approve ? "Listing approved" : "Listing rejected",
    message: approve
      ? `“${listing.title}” is now live on Bechedaw.`
      : `“${listing.title}” was rejected. Reason: ${rejectionReason}`,
    link: "/dashboard/seller/listings",
  });

  const updated = await col("listings").findOne({ _id });
  res.json({ listing: shape(updated, { owner: true }) });
});

/* PATCH /api/listings/:id/feature — admin toggle */
router.patch("/:id/feature", verifyAdmin, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await col("listings").findOne({ _id });
  if (!listing) return sendError(res, "INVALID_ID", "Listing not found.");

  const isFeatured = req.body?.isFeatured !== undefined ? Boolean(req.body.isFeatured) : !listing.isFeatured;
  await col("listings").updateOne({ _id }, { $set: { isFeatured, updatedAt: new Date() } });
  res.json({ ok: true, isFeatured });
});

export default router;
