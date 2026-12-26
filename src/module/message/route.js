import { Router } from "express";
import { getUnreadCount, getThreads, getThreadMessages, sendMessage, markThreadRead } from "./controller.js";
import { verifyToken } from "../../middleware/verifyToken.js";

const router = Router();

router.get("/unread", verifyToken, getUnreadCount);
router.get("/threads", verifyToken, getThreads);
router.get("/", verifyToken, getThreadMessages);
router.post("/", verifyToken, sendMessage);
router.post("/read", verifyToken, markThreadRead);

export default router;
