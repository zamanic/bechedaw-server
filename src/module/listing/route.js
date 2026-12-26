import { Router } from "express";
import {
  getListings,
  getSellerListings,
  getListingById,
  createListing,
  updateListing,
  removeListing,
  moderateListing,
  featureListing,
} from "./controller.js";
import { verifyToken, optionalVerifyToken, verifyApprovedSeller } from "../../middleware/verifyToken.js";
import { verifyAdmin } from "../../middleware/verifyAdmin.js";

const router = Router();

router.get("/", getListings);
router.get("/seller/me", verifyToken, verifyApprovedSeller, getSellerListings);
router.get("/:id", optionalVerifyToken, getListingById);
router.post("/", verifyToken, verifyApprovedSeller, createListing);
router.patch("/:id", verifyToken, updateListing);
router.delete("/:id", verifyToken, removeListing);
router.patch("/:id/approve", verifyToken, verifyAdmin, moderateListing);
router.patch("/:id/feature", verifyToken, verifyAdmin, featureListing);

export default router;
