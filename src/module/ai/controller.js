import { sendError } from "../../../lib/errors.js";
import { escapeRegex } from "../../../lib/validate.js";
import { extractIntent, askAssistant, geminiConfigured, PLATFORM_FAQ } from "../../../lib/gemini.js";
import { findCandidateListings, findKeywordFallbackListings, findTrendingListings } from "./model.js";

export function getAiStatus(req, res) {
  res.json({ configured: geminiConfigured(), model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite" });
}

export async function postAssistant(req, res) {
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

  let candidates = await findCandidateListings(primary, 8);
  if (!candidates.length && keywordRx) {
    candidates = await findKeywordFallbackListings(base, keywordRx);
  }

  let source = "matched";
  if (!candidates.length) {
    source = "trending";
    candidates = await findTrendingListings(base);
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
}
