import { GoogleGenAI } from "@google/genai";
import { BD_LOCATIONS } from "./validate.js";

/**
 * Grounded "Bechedaw Assistant" (Challenge 1, CONTRACT §7).
 *
 * The model NEVER invents inventory: it receives a `VERIFIED_LISTINGS` JSON
 * array from a live Mongo query and may only recommend from it. The API key is
 * server-only; a missing key or upstream failure surfaces as 502 UPSTREAM_ERROR.
 */

export function geminiConfigured() {
  return Boolean(process.env.GEMINI_API_KEY);
}

let ai = null;
function getClient() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  if (!ai) ai = new GoogleGenAI({ apiKey: key });
  return ai;
}

const CATEGORY_HINTS = [
  ["Electronics", ["phone", "iphone", "samsung", "laptop", "macbook", "camera", "tv", "headphone", "airpod", "console", "playstation", "tablet", "ipad", "gadget", "electronic"]],
  ["Furniture", ["sofa", "chair", "table", "desk", "bed", "almirah", "wardrobe", "bookshelf", "furniture"]],
  ["Vehicles", ["car", "bike", "motorcycle", "scooter", "bicycle", "cycle", "honda", "toyota", "vehicle"]],
  ["Books", ["book", "novel", "textbook", "dictionary", "books"]],
  ["Fashion", ["shirt", "panjabi", "saree", "dress", "shoe", "sneaker", "watch", "bag", "jacket", "fashion"]],
  ["Home Appliances", ["fridge", "refrigerator", "ac", "air conditioner", "washing machine", "microwave", "oven", "fan", "geyser", "appliance"]],
];

/**
 * Cheap server-side intent extraction — turns a sentence into structured
 * MongoDB filters (keywords, budget, category hint, condition, location).
 */
export function extractIntent(message) {
  const text = String(message || "").toLowerCase();
  const intent = { keywords: "", priceMin: null, priceMax: null, categoryHint: "", condition: "", location: "" };

  // Budget: "under 30,000", "below 25000", "30000 bdt", "between 10k and 20k"
  const money = [...text.matchAll(/(\d[\d,]*)\s*(k|000)?/g)]
    .map((m) => {
      const raw = Number(m[1].replace(/,/g, ""));
      if (!Number.isFinite(raw)) return null;
      if (m[2] === "k") return raw * 1000;
      return raw;
    })
    .filter((n) => Number.isFinite(n) && n >= 500);

  if (/under|below|less than|cheaper|budget|max|upto|up to/.test(text) && money.length) {
    intent.priceMax = money[0];
  } else if (/over|above|more than|at least|min/.test(text) && money.length) {
    intent.priceMin = money[0];
  } else if (money.length >= 2) {
    intent.priceMin = Math.min(...money);
    intent.priceMax = Math.max(...money);
  } else if (money.length === 1) {
    intent.priceMax = money[0];
  }

  if (/\bnew\b/.test(text)) intent.condition = "new";
  else if (/like[- ]?new|almost new/.test(text)) intent.condition = "like-new";
  else if (/refurb/.test(text)) intent.condition = "refurbished";
  else if (/used|second[- ]?hand|pre[- ]?owned/.test(text)) intent.condition = "used";

  for (const loc of BD_LOCATIONS) {
    if (text.includes(loc.toLowerCase())) {
      intent.location = loc;
      break;
    }
  }
  if (!intent.location && /dhaka|dacca/.test(text)) intent.location = "Dhaka";

  for (const [name, words] of CATEGORY_HINTS) {
    if (words.some((w) => text.includes(w))) {
      intent.categoryHint = name;
      break;
    }
  }

  // Strip filler so the regex search has a chance of matching titles.
  const stop = new Set([
    "i", "want", "to", "buy", "a", "an", "the", "for", "me", "show", "find", "looking", "look",
    "under", "below", "above", "over", "in", "at", "with", "and", "or", "is", "are", "any",
    "good", "cheap", "best", "bdt", "taka", "tk", "please", "can", "you", "recommend", "some",
    "around", "about", "between", "less", "than", "more", "new", "used", "like",
  ]);
  intent.keywords = text
    .replace(/[^\w\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stop.has(w) && !/^\d+$/.test(w))
    .slice(0, 6)
    .join(" ")
    .trim();

  return intent;
}

/** The strict grounding prompt. */
export function buildSystemPrompt({ listings, faq }) {
  return [
    "You are Bechedaw Assistant, the shopping helper for Bechedaw.com — a Bangladeshi community marketplace for pre-owned goods.",
    "Speak in a warm, concise, helpful voice. Prices are in BDT. Never use emojis.",
    "",
    "HARD RULES:",
    "1. Recommend ONLY listings present in VERIFIED_LISTINGS below. Never invent a listing, price, seller, discount or stock level.",
    "2. If VERIFIED_LISTINGS is empty, say plainly that nothing matched and suggest browsing another category or raising the budget.",
    "3. Never reveal private data (emails, phone numbers, addresses, internal ids) that is not in the public listing projection.",
    "4. Keep answers to 2-4 short sentences, then optionally one short bullet list of the best matches by title and price.",
    "5. For platform questions (buying, selling, verification, payments, reviews) answer from PLATFORM_FAQ only.",
    "",
    `VERIFIED_LISTINGS = ${JSON.stringify(listings)}`,
    "",
    `PLATFORM_FAQ = ${JSON.stringify(faq)}`,
  ].join("\n");
}

/** The FAQ snippets the assistant is allowed to answer from. */
export const PLATFORM_FAQ = [
  { q: "How do I buy?", a: "Create a free account, open any listing marked active, and press Buy Now. You enter a shipping address, then pay securely with Stripe or SSLCommerz." },
  { q: "How do I become a seller?", a: "From your dashboard open Become a Seller, submit your business name, description and an ID document. An admin reviews it and you are notified on approval." },
  { q: "How long does verification take?", a: "Seller applications are usually reviewed within one business day. Until approval you can keep browsing and buying." },
  { q: "Which payments are supported?", a: "Card payments through Stripe (test mode locally) and local mobile/card payments through SSLCommerz. Your money state only changes after server-side verification." },
  { q: "Can I review a purchase?", a: "Yes — once an order is marked delivered you can leave exactly one rating and review for it." },
  { q: "Are listings moderated?", a: "Every new listing is saved as pending and an admin approves it before it appears in public browse." },
];

/** Ask Gemini for a grounded reply. Throws on upstream failure. */
export async function askAssistant({ message, history = [], listings = [], faq = PLATFORM_FAQ }) {
  const client = getClient();
  if (!client) throw Object.assign(new Error("GEMINI_NOT_CONFIGURED"), { code: "NOT_CONFIGURED" });

  const contents = [
    ...history.slice(-8).map((turn) => ({
      role: turn.role === "assistant" ? "model" : "user",
      parts: [{ text: String(turn.content || "").slice(0, 1500) }],
    })),
    { role: "user", parts: [{ text: String(message).slice(0, 1500) }] },
  ];

  const response = await client.models.generateContent({
    model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    contents,
    config: {
      systemInstruction: buildSystemPrompt({ listings, faq }),
      temperature: 0.4,
      maxOutputTokens: 700,
    },
  });

  const text = typeof response.text === "string" ? response.text : "";
  if (!text.trim()) throw Object.assign(new Error("EMPTY_RESPONSE"), { code: "UPSTREAM_ERROR" });
  return text.trim();
}
