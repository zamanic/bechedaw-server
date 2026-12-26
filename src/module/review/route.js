import { Router } from "express";
import { createReview, getListingReviews, getMyReviews, getSellerReceivedReviews, removeReview } from "./controller.js";
import { verifyToken, verifyApprovedSeller } from "../../middleware/verifyToken.js";

const router = Router();

router.post("/", verifyToken, createReview);
router.get("/listing/:listingId", getListingReviews);
router.get("/me", verifyToken, getMyReviews);
router.get("/seller", verifyToken, verifyApprovedSeller, getSellerReceivedReviews);
router.delete("/:id", verifyToken, removeReview);

export default router;
