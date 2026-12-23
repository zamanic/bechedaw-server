import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { validateProfile } from "../lib/validate.js";
import { verifyToken, userId } from "../middleware/verifyToken.js";

/** /api/users — profile, wishlist, public seller storefront (CONTRACT §6.1). */

const router = Router();

const PUBLIC_USER_FIELDS = {
  name: 1, email: 1, image: 1, profileImage: 1, role: 1, sellerStatus: 1,
  businessName: 1, businessDescription: 1, createdAt: 1,
};
const ME_FIELDS = { ...PUBLIC_USER_FIELDS, phone: 1, address: 1, wishlist: 1, wishlistPriceMap: 1, isBanned: 1 };

function shapeMe(user) {
  return {
    id: String(user._id),
    name: user.name ?? "",
    email: user.email ?? "",
    image: user.profileImage || user.image || "",
    role: user.role ?? "user",
    sellerStatus: user.sellerStatus ?? null,
    phone: user.phone ?? "",
    address: user.address ?? "",
    businessName: user.businessName ?? "",
    businessDescription: user.businessDescription ?? "",
    isBanned: Boolean(user.isBanned),
    wishlistCount: Array.isArray(user.wishlist) ? user.wishlist.length : 0,
    createdAt: user.createdAt ?? null,
  };
}

/* GET /api/users/me — profile + wishlist count */
router.get("/me", verifyToken, async (req, res) => {
  const user = await col("user").findOne({ _id: toObjectId(userId(req)) }, { projection: ME_FIELDS });
  if (!user) return sendError(res, "UNAUTHORIZED", "Your account could not be found.");
  res.json({ user: shapeMe(user) });
});

/* PATCH /api/users/me — update own profile */
router.patch("/me", verifyToken, async (req, res) => {
  const { error, value } = validateProfile(req.body, { isSeller: req.user.role === "seller" });
  if (error) return sendError(res, "VALIDATION", error);

  const patch = { ...value, updatedAt: new Date() };
  if (value.profileImage !== undefined) patch.image = value.profileImage;

  await col("user").updateOne({ _id: toObjectId(userId(req)) }, { $set: patch });
  const user = await col("user").findOne({ _id: toObjectId(userId(req)) }, { projection: ME_FIELDS });
  res.json({ user: shapeMe(user) });
});

/* GET /api/users/wishlist — populated active wishlist + price-drop flags */
router.get("/wishlist", verifyToken, async (req, res) => {
  const user = await col("user").findOne(
    { _id: toObjectId(userId(req)) },
    { projection: { wishlist: 1, wishlistPriceMap: 1 } }
  );
  const ids = (user?.wishlist ?? []).map(toObjectId).filter(Boolean);
  if (!ids.length) return res.json({ data: [] });

  const listings = await col("listings")
    .find(
      { _id: { $in: ids }, isDeleted: { $ne: true } },
      { projection: { title: 1, images: 1, price: 1, condition: 1, location: 1, status: 1, categoryName: 1, sellerId: 1 } }
    )
    .toArray();

  const map = user?.wishlistPriceMap ?? {};
  const data = listings.map((l) => {
    const saved = Number(map[String(l._id)]);
    const priceDrop = Number.isFinite(saved) && saved > l.price;
    return {
      id: String(l._id),
      title: l.title,
      image: l.images?.[0] ?? "",
      price: l.price,
      condition: l.condition,
      location: l.location,
      status: l.status,
      categoryName: l.categoryName ?? "",
      savedPrice: Number.isFinite(saved) ? saved : l.price,
      priceDrop,
      dropAmount: priceDrop ? saved - l.price : 0,
    };
  });

  res.json({ data });
});

/* POST /api/users/wishlist/:listingId — save listing + snapshot its price */
router.post("/wishlist/:listingId", verifyToken, async (req, res) => {
  const _id = toObjectId(req.params.listingId);
  if (!_id) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const listing = await col("listings").findOne({ _id, isDeleted: { $ne: true } }, { projection: { price: 1 } });
  if (!listing) return sendError(res, "INVALID_ID", "Listing not found.");

  await col("user").updateOne(
    { _id: toObjectId(userId(req)) },
    {
      $addToSet: { wishlist: String(_id) },
      $set: { [`wishlistPriceMap.${String(_id)}`]: listing.price, updatedAt: new Date() },
    }
  );
  res.json({ ok: true, saved: true });
});

/* DELETE /api/users/wishlist/:listingId */
router.delete("/wishlist/:listingId", verifyToken, async (req, res) => {
  const id = String(req.params.listingId);
  await col("user").updateOne(
    { _id: toObjectId(userId(req)) },
    { $pull: { wishlist: id }, $unset: { [`wishlistPriceMap.${id}`]: "" }, $set: { updatedAt: new Date() } }
  );
  res.json({ ok: true, saved: false });
});

/* GET /api/users/sellers/:id — public approved-seller storefront */
router.get("/sellers/:id", async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That seller id is not valid.");

  const user = await col("user").findOne(
    { _id, role: "seller", sellerStatus: "approved" },
    { projection: PUBLIC_USER_FIELDS }
  );
  if (!user) return sendError(res, "INVALID_ID", "Seller not found.");

  const [listings, ratingAgg] = await Promise.all([
    col("listings")
      .find(
        { sellerId: String(_id), status: "active", isDeleted: { $ne: true } },
        { projection: { title: 1, images: 1, price: 1, condition: 1, location: 1, views: 1, categoryName: 1, isFeatured: 1 } }
      )
      .sort({ createdAt: -1 })
      .limit(24)
      .toArray(),
    col("reviews")
      .aggregate([
        { $match: { sellerId: String(_id) } },
        { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
      ])
      .toArray(),
  ]);

  const rating = ratingAgg[0] ?? { avg: 0, count: 0 };

  res.json({
    seller: {
      id: String(user._id),
      name: user.name ?? "",
      image: user.profileImage || user.image || "",
      businessName: user.businessName ?? "",
      businessDescription: user.businessDescription ?? "",
      createdAt: user.createdAt ?? null,
    },
    rating: { average: Number((rating.avg ?? 0).toFixed(2)), count: rating.count ?? 0 },
    listings: listings.map((l) => ({
      id: String(l._id),
      title: l.title,
      image: l.images?.[0] ?? "",
      price: l.price,
      condition: l.condition,
      location: l.location,
      views: l.views ?? 0,
      categoryName: l.categoryName ?? "",
      isFeatured: Boolean(l.isFeatured),
    })),
  });
});

export default router;
