import { Router } from "express";
import { getCategories, getCategoryById, createCategory, updateCategory, removeCategory } from "./controller.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { verifyAdmin } from "../../middleware/verifyAdmin.js";

const router = Router();

router.get("/", getCategories);
router.get("/:id", getCategoryById);
router.post("/", verifyToken, verifyAdmin, createCategory);
router.patch("/:id", verifyToken, verifyAdmin, updateCategory);
router.put("/:id", verifyToken, verifyAdmin, updateCategory);
router.delete("/:id", verifyToken, verifyAdmin, removeCategory);

export default router;
