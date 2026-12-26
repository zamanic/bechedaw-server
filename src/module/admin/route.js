import { Router } from "express";
import {
  getAdminUsers,
  getAdminUserById,
  banUser,
  promoteUser,
  getAdminOrders,
  getAdminListings,
  getAdminReviews,
  removeAdminReview,
} from "./controller.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { verifyAdmin } from "../../middleware/verifyAdmin.js";

const router = Router();

router.use(verifyToken, verifyAdmin);

router.get("/users", getAdminUsers);
router.get("/users/:id", getAdminUserById);
router.patch("/users/:id/ban", banUser);
router.patch("/users/:id/promote", promoteUser);
router.get("/orders", getAdminOrders);
router.get("/listings", getAdminListings);
router.get("/reviews", getAdminReviews);
router.delete("/reviews/:id", removeAdminReview);

export default router;
