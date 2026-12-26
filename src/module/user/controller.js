import { sendError } from "../../../lib/errors.js";
import { validateProfile } from "../../../lib/validate.js";
import { userId } from "../../middleware/verifyToken.js";
import {
  findUserById,
  updateUserById,
  findWishlistListings,
  findListingPriceById,
  addWishlistEntry,
  removeWishlistEntry,
  findApprovedSellerById,
  findSellerListingsForStorefront,
  aggregateSellerRating,
} from "./model.js";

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

export async function getMe(req, res) {
  const user = await findUserById(userId(req));
  if (!user) return sendError(res, "UNAUTHORIZED", "Your account could not be found.");
  return res.json({ user: shapeMe(user) });
}

export async function updateMe(req, res) {
  const { error, value } = validateProfile(req.body, { isSeller: req.user.role === "seller" });
  if (error) return sendError(res, "VALIDATION", error);

  const patch = { ...value };
  if (value.profileImage !== undefined) patch.image = value.profileImage;

  await updateUserById(userId(req), patch);
  const user = await findUserById(userId(req));
  return res.json({ user: shapeMe(user) });
}

export async function getWishlist(req, res) {
  const user = await findUserById(userId(req), { wishlist: 1, wishlistPriceMap: 1 });
  const wishlist = user?.wishlist ?? [];
  if (!wishlist.length) return res.json({ data: [] });

  const listings = await findWishlistListings(wishlist);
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

  return res.json({ data });
}

export async function addWishlistItem(req, res) {
  const listingId = String(req.params.listingId);
  const listing = await findListingPriceById(listingId);
  if (!listing) return sendError(res, "INVALID_ID", "Listing not found.");

  await addWishlistEntry(userId(req), listingId, listing.price);
  return res.json({ ok: true, saved: true });
}

export async function removeWishlistItem(req, res) {
  await removeWishlistEntry(userId(req), String(req.params.listingId));
  return res.json({ ok: true, saved: false });
}

export async function getSellerStorefront(req, res) {
  const sellerId = String(req.params.id);
  const user = await findApprovedSellerById(sellerId);
  if (!user) return sendError(res, "INVALID_ID", "Seller not found.");

  const [listings, rating] = await Promise.all([
    findSellerListingsForStorefront(sellerId),
    aggregateSellerRating(sellerId),
  ]);

  return res.json({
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
}
