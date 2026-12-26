import { sendError } from "../../../lib/errors.js";
import { validateListing, escapeRegex, readPagination, paginate } from "../../../lib/validate.js";
import { notify } from "../../../lib/notify.js";
import { toObjectId } from "../../config/db.js";
import { userId } from "../../middleware/verifyToken.js";
import {
  findListings,
  countListings,
  findListingByObjectId,
  incrementListingViews,
  findSellerSummaryById,
  findListingRatingSummary,
  findRecentListingReviews,
  findCategoryByObjectId,
  insertListing,
  countActiveOrdersForListing,
  updateListingById,
  findWatchersOfListing,
  countOrdersForListing,
  deleteListingById,
} from "./model.js";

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

export async function getListings(req, res) {
  const filter = buildFilter(req.query, { publicOnly: true });
  const { page, pageSize, skip } = readPagination(req.query);
  const sort = SORTS[String(req.query.sort)] ?? SORTS.newest;

  const [rows, totalItems] = await Promise.all([
    findListings(filter, sort, skip, pageSize),
    countListings(filter),
  ]);

  res.json(paginate(rows.map((l) => shape(l)), { page, pageSize, totalItems }));
}

export async function getSellerListings(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 20 });
  const filter = { sellerId: userId(req), isDeleted: { $ne: true } };
  if (req.query.status) filter.status = String(req.query.status);

  const [rows, totalItems] = await Promise.all([
    findListings(filter, { createdAt: -1 }, skip, pageSize),
    countListings(filter),
  ]);
  res.json(paginate(rows.map((l) => shape(l, { owner: true })), { page, pageSize, totalItems }));
}

export async function getListingById(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await findListingByObjectId(_id);
  if (!listing || listing.isDeleted) return sendError(res, "INVALID_ID", "Listing not found.");

  const viewer = req.user ?? null;
  const isOwner = viewer && viewer.id === listing.sellerId;
  const isAdmin = viewer && viewer.role === "admin";
  if (listing.status !== "active" && !isOwner && !isAdmin) {
    return sendError(res, "INVALID_ID", "This listing is not available.");
  }

  if (listing.status === "active" && !isOwner) {
    await incrementListingViews(_id);
    listing.views = (listing.views ?? 0) + 1;
  }

  const [seller, ratingAgg, reviews] = await Promise.all([
    findSellerSummaryById(listing.sellerId),
    findListingRatingSummary(_id),
    findRecentListingReviews(_id, 6),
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
}

export async function createListing(req, res) {
  const { error, value } = validateListing(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  const categoryId = toObjectId(value.categoryId);
  if (!categoryId) return sendError(res, "VALIDATION", "Choose a valid category.");
  const category = await findCategoryByObjectId(categoryId, true);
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

  const result = await insertListing(doc);
  res.status(201).json({ listing: shape({ ...doc, _id: result.insertedId }, { owner: true }) });
}

export async function updateListing(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await findListingByObjectId(_id);
  if (!listing) return sendError(res, "INVALID_ID", "Listing not found.");

  const isOwner = listing.sellerId === req.user.id;
  const isAdmin = req.user.role === "admin";
  if (!isOwner && !isAdmin) return sendError(res, "FORBIDDEN", "You cannot edit this listing.");

  const { error, value } = validateListing(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  if (Number(value.price) !== Number(listing.price)) {
    const locked = await countActiveOrdersForListing(_id);
    if (locked > 0) {
      return sendError(res, "CONFLICT", "This listing has paid orders in progress, so its price is locked.");
    }
  }

  const categoryId = toObjectId(value.categoryId);
  const category = categoryId ? await findCategoryByObjectId(categoryId) : null;
  if (!category) return sendError(res, "VALIDATION", "Choose a valid category.");

  const patch = {
    ...value,
    categoryId: category._id,
    categoryName: category.name,
    categorySlug: category.slug,
  };
  if (!isAdmin) {
    patch.status = "pending";
    patch.rejectionReason = "";
  }

  await updateListingById(_id, patch);

  if (Number(value.price) < Number(listing.price)) {
    const watchers = await findWatchersOfListing(String(_id));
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

  const updated = await findListingByObjectId(_id);
  res.json({ listing: shape(updated, { owner: isOwner || isAdmin }) });
}

export async function removeListing(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await findListingByObjectId(_id);
  if (!listing) return sendError(res, "INVALID_ID", "Listing not found.");

  const isOwner = listing.sellerId === req.user.id;
  const isAdmin = req.user.role === "admin";
  if (!isOwner && !isAdmin) return sendError(res, "FORBIDDEN", "You cannot delete this listing.");

  const orders = await countOrdersForListing(_id);
  if (orders > 0) {
    await updateListingById(_id, { isDeleted: true, status: "sold" });
    return res.json({ ok: true, softDeleted: true });
  }
  await deleteListingById(_id);
  res.json({ ok: true, softDeleted: false });
}

export async function moderateListing(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const approve = req.body?.approve !== false;
  const listing = await findListingByObjectId(_id);
  if (!listing) return sendError(res, "INVALID_ID", "Listing not found.");

  const status = approve ? "active" : "rejected";
  const rejectionReason = approve ? "" : String(req.body?.reason ?? "Does not meet marketplace guidelines.").slice(0, 200);

  await updateListingById(_id, { status, rejectionReason });

  await notify({
    userId: listing.sellerId,
    type: approve ? "listing_approved" : "listing_rejected",
    title: approve ? "Listing approved" : "Listing rejected",
    message: approve
      ? `“${listing.title}” is now live on Bechedaw.`
      : `“${listing.title}” was rejected. Reason: ${rejectionReason}`,
    link: "/dashboard/seller?tab=listings",
  });

  const updated = await findListingByObjectId(_id);
  res.json({ listing: shape(updated, { owner: true }) });
}

export async function featureListing(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await findListingByObjectId(_id);
  if (!listing) return sendError(res, "INVALID_ID", "Listing not found.");

  const isFeatured = req.body?.isFeatured !== undefined ? Boolean(req.body.isFeatured) : !listing.isFeatured;
  await updateListingById(_id, { isFeatured });
  res.json({ ok: true, isFeatured });
}
