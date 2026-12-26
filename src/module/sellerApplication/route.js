import { Router } from "express";
import { submitApplication, getMyApplication, getApplications, reviewApplication } from "./controller.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { verifyAdmin } from "../../middleware/verifyAdmin.js";

const router = Router();

router.post("/", verifyToken, submitApplication);
router.get("/me", verifyToken, getMyApplication);
router.get("/", verifyToken, verifyAdmin, getApplications);
router.patch("/:id", verifyToken, verifyAdmin, reviewApplication);

export default router;
