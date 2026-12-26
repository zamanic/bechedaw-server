import { Router } from "express";
import {
  getMe,
  updateMe,
  getWishlist,
  addWishlistItem,
  removeWishlistItem,
  getSellerStorefront,
} from "./controller.js";
import { verifyToken } from "../../middleware/verifyToken.js";

const router = Router();

router.get("/me", verifyToken, getMe);
router.patch("/me", verifyToken, updateMe);
router.get("/wishlist", verifyToken, getWishlist);
router.post("/wishlist/:listingId", verifyToken, addWishlistItem);
router.delete("/wishlist/:listingId", verifyToken, removeWishlistItem);
router.get("/sellers/:id", getSellerStorefront);

export default router;
