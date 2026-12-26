import { Router } from "express";
import { createReport, getReports, updateReport } from "./controller.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { verifyAdmin } from "../../middleware/verifyAdmin.js";

const router = Router();

router.post("/", verifyToken, createReport);
router.get("/", verifyToken, verifyAdmin, getReports);
router.patch("/:id", verifyToken, verifyAdmin, updateReport);

export default router;
