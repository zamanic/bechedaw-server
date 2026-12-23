import { Router } from "express";
import { col } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { escapeRegex } from "../lib/validate.js";
import { extractIntent, askAssistant, geminiConfigured, PLATFORM_FAQ } from "../lib/gemini.js";

/**
 * /api/ai — Challenge 1: the grounded "Bechedaw Assistant".
 *
 * Flow: intent is extracted server-side → ONE live Mongo query produces the
 * candidate set → those candidates are the ONLY inventory the model may talk
 * about (CONTRACT §7, BINV-010). The API key never leaves the server.
 */

const router = Router();

/* GET /api/ai/status — lets the UI hide the widget when no key is configured */
router.get("/status", (req, res) => {
  res.json({ configured: geminiConfigured(), model: process.env.GEMINI_MODEL || "gemini-2.5-flash" });
});

/* POST /api/ai/assistant — grounded chat turn */
router.post("/assistant", async (req, res) => {
  if (!geminiConfigured()) {
    return sendError(res, "NOT_CONFIGURED", "The Bechedaw Assistant is not configured yet.");
  }

  const message = String(req.body?.message ?? "").trim();
  if (message.length < 2) return sendError(res, "VALIDATION", "Type a question for the assistant.");
  if (message.length > 500) return sendError(res, "VALIDATION", "Keep your question under 500 characters.");

  const intent = extractIntent(message);
  const base = { status: "active", isDeleted: { $ne: true } };

  const keywordRx = intent.keywords
    ? { $regex: escapeRegex(intent.keywords.split(" ")[0]), $options: "i" }
    : null;

  /* Primary filter: everything the sentence told us. */
  const primary = { ...base };
  const ors = [];
  if (keywordRx) ors.push({ title: keywordRx }, { tags: keywordRx });
  if (intent.categoryHint) ors.push({ categoryName: intent.categoryHint });
  if (ors.length) primary.$or = ors;
  if (Number.isFinite(intent.priceMin) || Number.isFinite(intent.priceMax)) {
    primary.price = {};
    if (Number.isFinite(intent.priceMin)) primary.price.$gte = intent.priceMin;
    if (Number.isFinite(intent.priceMax)) primary.price.$lte = intent.priceMax;
  }
  if (intent.condition) primary.condition = intent.condition;
  if (intent.location) primary.location = { $regex: escapeRegex(intent.location), $options: "i" };

  let candidates = await col("listings")
    .find(primary, { projection: { title: 1, price: 1, condition: 1, location: 1, categoryName: 1 } })
    .sort({ isFeatured: -1, views: -1 })
    .limit(8)
    .toArray();

  /* Fallback 1: widen to keywords only. */
  if (!candidates.length && keywordRx) {
    candidates = await col("listings")
      .find({ ...base, $or: [{ title: keywordRx }, { tags: keywordRx }] }, { projection: { title: 1, price: 1, condition: 1, location: 1, categoryName: 1 } })
      .limit(8)
      .toArray();
  }

  /* Fallback 2: trending — but only ever present in the payload as "suggestions". */
  let source = "matched";
  if (!candidates.length) {
    source = "trending";
    candidates = await col("listings")
      .find(base, { projection: { title: 1, price: 1, condition: 1, location: 1, categoryName: 1 } })
      .sort({ isFeatured: -1, views: -1 })
      .limit(6)
      .toArray();
  }

  const verified = candidates.map((l) => ({
    id: String(l._id),
    title: l.title,
    price: l.price,
    condition: l.condition,
    location: l.location,
    categoryName: l.categoryName ?? "",
  }));

  let reply;
  try {
    reply = await askAssistant({
      message,
      history: Array.isArray(req.body?.history) ? req.body.history : [],
      listings: verified,
      faq: PLATFORM_FAQ,
    });
  } catch (error) {
    if (error?.code === "NOT_CONFIGURED") {
      return sendError(res, "NOT_CONFIGURED", "The Bechedaw Assistant is not configured yet.");
    }
    return sendError(res, "UPSTREAM_ERROR", "The assistant is unavailable right now. Please try again.");
  }

  res.json({ reply, source, listings: verified.slice(0, 4) });
});

export default router;
