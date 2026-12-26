import { Router } from "express";
import { getAdminAnalytics, getSellerAnalytics, getUserAnalytics } from "./controller.js";
import { verifyToken, verifyApprovedSeller } from "../../middleware/verifyToken.js";
import { verifyAdmin } from "../../middleware/verifyAdmin.js";

const router = Router();

router.get("/admin", verifyToken, verifyAdmin, getAdminAnalytics);
router.get("/seller", verifyToken, verifyApprovedSeller, getSellerAnalytics);
router.get("/user", verifyToken, getUserAnalytics);

export default router;
