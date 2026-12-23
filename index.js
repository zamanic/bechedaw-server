import "dotenv/config";
import express from "express";
import cors from "cors";
import { connectToMongoDB, ensureIndexes } from "./lib/mongo.js";
import { sendError } from "./lib/errors.js";

/**
 * Bechedaw API entry point (CONTRACT §1).
 *
 *  • CORS is an explicit allow-list (never a wide-open `cors()`).
 *  • The Stripe webhook needs the RAW body, so it is mounted before `express.json()`.
 *  • One error envelope for the whole app (`{ code, message }`).
 *  • Top-level `await connectToMongoDB()` + `ensureIndexes()` before listening.
 */

const app = express();
const PORT = process.env.PORT || 8000;

/* --- CORS: explicit allow-list from CLIENT_URL (+ PRODUCTION_URL) --- */
const allowedOrigins = [process.env.CLIENT_URL, process.env.PRODUCTION_URL]
  .filter(Boolean)
  .flatMap((value) => String(value).split(","))
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);

app.use(
  cors({
    origin(origin, cb) {
      // Allow same-origin / server-to-server calls with no Origin header.
      if (!origin || allowedOrigins.includes(origin.replace(/\/+$/, ""))) return cb(null, true);
      return cb(new Error(`Origin ${origin} not allowed by CORS`));
    },
    credentials: true,
  })
);

/* --- Stripe webhook: needs the RAW body, so it precedes express.json() --- */
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  try {
    const { handleStripeWebhook } = await import("./lib/stripe.js");
    const result = await handleStripeWebhook(req, res);
    if (!res.headersSent) res.json(result ?? { received: true });
  } catch (error) {
    console.error("[bechedaw] webhook error:", error?.message ?? error);
    if (!res.headersSent) sendError(res, "UPSTREAM_ERROR", "Webhook could not be processed.");
  }
});

app.use(express.json({ limit: "2mb" }));

/* --- Health check --- */
app.get("/", (req, res) => {
  res.json({
    ok: true,
    service: "bechedaw-api",
    message: "Bechedaw API is running.",
    time: new Date().toISOString(),
  });
});

/* --- Routes (mounted per slice) --- */
const { default: apiRouter } = await import("./routes/index.js");
app.use("/api", apiRouter);

/* --- 404: unknown route, same envelope --- */
app.use((req, res) => {
  sendError(res, "INVALID_ID", `No route matches ${req.method} ${req.originalUrl}.`);
});

/* --- Central error handler: Express 5 forwards async rejections here --- */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error("[bechedaw] unhandled error:", err);
  if (res.headersSent) return;
  sendError(res, "SERVER_ERROR", "Something went wrong on our side. Please try again.");
});

await connectToMongoDB();
try {
  await ensureIndexes();
} catch (err) {
  console.warn("[bechedaw] index creation skipped:", err.message);
}

// On Vercel the platform owns the listener; locally we listen ourselves.
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`[bechedaw] server running at http://localhost:${PORT}`);
  });
}

export default app;
