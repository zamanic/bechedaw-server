import { Router } from "express";

import userRoutes from "./userRoutes.js";
import categoryRoutes from "./categoryRoutes.js";
import listingRoutes from "./listingRoutes.js";
import orderRoutes from "./orderRoutes.js";
import paymentRoutes from "./paymentRoutes.js";
import reviewRoutes from "./reviewRoutes.js";
import sellerApplicationRoutes from "./sellerApplicationRoutes.js";
import notificationRoutes from "./notificationRoutes.js";
import messageRoutes from "./messageRoutes.js";
import analyticsRoutes from "./analyticsRoutes.js";
import adminRoutes from "./adminRoutes.js";
import aiRoutes from "./aiRoutes.js";

/**
 * The single mount point for `/api` (CONTRACT §6.1).
 *
 * `index.js` imports this module once, so every feature router lives behind one
 * prefix and one CORS policy. Order matters only for the webhook, which is
 * mounted earlier in `index.js` because it needs the raw body.
 */

const router = Router();

router.get("/", (req, res) => {
  res.json({ ok: true, service: "bechedaw-api", version: 1 });
});

router.use("/users", userRoutes);
router.use("/categories", categoryRoutes);
router.use("/listings", listingRoutes);
router.use("/orders", orderRoutes);
router.use("/payments", paymentRoutes);
router.use("/reviews", reviewRoutes);
router.use("/seller-applications", sellerApplicationRoutes);
router.use("/notifications", notificationRoutes);
router.use("/messages", messageRoutes);
router.use("/analytics", analyticsRoutes);
router.use("/admin", adminRoutes);
router.use("/ai", aiRoutes);

export default router;
