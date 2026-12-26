import { Router } from "express";
import { createOrder, getOrders, getOrderById, shipOrder, deliverOrder, cancelOrder, refundOrder } from "./controller.js";
import { verifyToken, verifyApprovedSeller } from "../../middleware/verifyToken.js";
import { verifyAdmin } from "../../middleware/verifyAdmin.js";

const router = Router();

router.post("/", verifyToken, createOrder);
router.get("/", verifyToken, getOrders);
router.get("/:id", verifyToken, getOrderById);
router.patch("/:id/ship", verifyToken, verifyApprovedSeller, shipOrder);
router.patch("/:id/deliver", verifyToken, deliverOrder);
router.patch("/:id/cancel", verifyToken, cancelOrder);
router.post("/:id/refund", verifyToken, verifyAdmin, refundOrder);

export default router;
