import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { readPagination, paginate, escapeRegex } from "../lib/validate.js";
import { verifyAdmin, userId } from "../middleware/verifyToken.js";
import { notify } from "../lib/notify.js";

/**
 * /api/admin — platform administration (Challenge 3, admin plane).
 *
 * Every route here is behind `verifyAdmin`. Listing moderation lives in
 * `listingRoutes.js` and category CRUD in `categoryRoutes.js`; this router
 * owns users, orders and review moderation.
 */

const router = Router();

router.use(verifyAdmin);

/* GET /api/admin/users — search / filter / paginate the member directory */
router.get("/users", async (req, res) => {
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

  const [rows, totalItems] = await Promise.all([
    col("user")
      .find(filter, {
        projection: { name: 1, email: 1, image: 1, profileImage: 1, role: 1, sellerStatus: 1, isBanned: 1, createdAt: 1, businessName: 1 },
      })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .toArray(),
    col("user").countDocuments(filter),
  ]);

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
});

/* GET /api/admin/users/:id — profile + activity counts */
router.get("/users/:id", async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That user id is not valid.");

  const user = await col("user").findOne({ _id }, { projection: { wishlist: 0 } });
  if (!user) return sendError(res, "INVALID_ID", "User not found.");

  const idStr = String(_id);
  const [listings, purchases, sales, spendAgg, reviewCount] = await Promise.all([
    col("listings").countDocuments({ sellerId: idStr }),
    col("orders").countDocuments({ buyerId: idStr }),
    col("orders").countDocuments({ sellerId: idStr }),
    col("orders").aggregate([{ $match: { buyerId: idStr, paymentStatus: "paid" } }, { $group: { _id: null, spend: { $sum: "$amount" } } }]).toArray(),
    col("reviews").countDocuments({ sellerId: idStr }),
  ]);

  res.json({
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
      listings,
      purchases,
      sales,
      totalSpend: spendAgg[0]?.spend ?? 0,
      reviewsReceived: reviewCount,
    },
  });
});

/* PATCH /api/admin/users/:id/ban — suspend / reinstate an account */
router.patch("/users/:id/ban", async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That user id is not valid.");
  if (String(_id) === userId(req)) return sendError(res, "FORBIDDEN", "You cannot ban your own account.");

  const user = await col("user").findOne({ _id });
  if (!user) return sendError(res, "INVALID_ID", "User not found.");

  const isBanned = req.body?.isBanned !== undefined ? Boolean(req.body.isBanned) : !user.isBanned;
  await col("user").updateOne({ _id }, { $set: { isBanned, updatedAt: new Date() } });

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
});

/* PATCH /api/admin/users/:id/promote — grant approved seller rights */
router.patch("/users/:id/promote", async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That user id is not valid.");

  const user = await col("user").findOne({ _id });
  if (!user) return sendError(res, "INVALID_ID", "User not found.");
  if (user.role === "admin") return sendError(res, "CONFLICT", "Administrators already have full access.");

  const now = new Date();
  await col("user").updateOne({ _id }, { $set: { role: "seller", sellerStatus: "approved", updatedAt: now } });
  await col("sellerApplications").updateOne(
    { userId: String(_id) },
    {
      $set: {
        userId: String(_id),
        applicantName: user.name,
        applicantEmail: user.email,
        businessName: user.businessName || user.name,
        businessDescription: user.businessDescription || "Promoted to seller by an administrator.",
        nidOrDocument: "https://example.com/promoted-by-admin.png",
        status: "approved",
        reviewNote: "Approved by administrator.",
        reviewedAt: now,
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true }
  );

  await notify({
    userId: String(_id),
    type: "seller_approved",
    title: "You are now an approved seller",
    message: "An administrator approved your seller account. You can publish listings now.",
    link: "/dashboard/seller/listings",
    email: user.email,
  });

  res.json({ ok: true, role: "seller", sellerStatus: "approved" });
});

/* GET /api/admin/orders — every order on the platform */
router.get("/orders", async (req, res) => {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 15 });
  const filter = {};
  if (req.query.status) filter.status = String(req.query.status);
  if (req.query.paymentStatus) filter.paymentStatus = String(req.query.paymentStatus);

  const [rows, totalItems] = await Promise.all([
    col("orders").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("orders").countDocuments(filter),
  ]);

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
});

/* GET /api/admin/listings — every listing, whatever its status (BINV-001) */
router.get("/listings", async (req, res) => {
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

  const [rows, totalItems] = await Promise.all([
    col("listings").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("listings").countDocuments(filter),
  ]);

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
});

/* GET /api/admin/reviews — moderation queue */
router.get("/reviews", async (req, res) => {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 15 });
  const [rows, totalItems] = await Promise.all([
    col("reviews").find({}).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("reviews").countDocuments(),
  ]);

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
});

/* DELETE /api/admin/reviews/:id — abusive review takedown */
router.delete("/reviews/:id", async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That review id is not valid.");
  await col("reviews").deleteOne({ _id });
  res.json({ ok: true });
});

export default router;
