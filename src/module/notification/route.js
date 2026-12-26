import { Router } from "express";
import { getNotifications, markAllRead, markOneRead, removeNotification } from "./controller.js";
import { verifyToken } from "../../middleware/verifyToken.js";

const router = Router();

router.get("/", verifyToken, getNotifications);
router.post("/read-all", verifyToken, markAllRead);
router.patch("/:id/read", verifyToken, markOneRead);
router.delete("/:id", verifyToken, removeNotification);

export default router;
