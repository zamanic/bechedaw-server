import { Router } from "express";
import { getAiStatus, postAssistant } from "./controller.js";

const router = Router();

router.get("/status", getAiStatus);
router.post("/assistant", postAssistant);

export default router;
