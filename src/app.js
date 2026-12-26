import express from "express";
import cors from "cors";
import { databaseMiddleware } from "./middleware/databaseMiddleware.js";
import { handleStripeWebhook } from "../lib/stripe.js";
import { sendError } from "../lib/errors.js";

import userRoutes from "./module/user/route.js";
import categoryRoutes from "./module/category/route.js";
import productRoutes from "./module/product/route.js";
import listingRoutes from "./module/listing/route.js";
import orderRoutes from "./module/order/route.js";
import paymentRoutes from "./module/payment/route.js";
import reviewRoutes from "./module/review/route.js";
import sellerApplicationRoutes from "./module/sellerApplication/route.js";
import notificationRoutes from "./module/notification/route.js";
import messageRoutes from "./module/message/route.js";
import analyticsRoutes from "./module/analytics/route.js";
import adminRoutes from "./module/admin/route.js";
import aiRoutes from "./module/ai/route.js";
import reportRoutes from "./module/report/route.js";

/**
 * Express application setup (Helper Instructions §6).
 * Routes, CORS, body parsers and middleware are registered here in one place.
 * No DB queries or business logic live in this file.
 */

const app = express();

/* CORS: explicit allow-list from CLIENT_URL (+ PRODUCTION_URL) */
const allowedOrigins = [process.env.CLIENT_URL, process.env.PRODUCTION_URL]
  .filter(Boolean)
  .flatMap((value) => String(value).split(","))
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);

app.use(
  cors({
    origin(origin, cb) {
      if (!origin || allowedOrigins.includes(origin.replace(/\/+$/, ""))) return cb(null, true);
      return cb(new Error(`Origin ${origin} not allowed by CORS`));
    },
    credentials: true,
  })
);

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    service: "bechedaw-api",
    message: "Hello World from PH.. Modular Server",
    time: new Date().toISOString(),
  });
});

// Ensure MongoDB is connected before webhooks or module routes touch collections.
app.use(databaseMiddleware);

/* Stripe webhook needs the RAW body, so it precedes express.json(). */
const stripeWebhook = async (req, res) => {
  try {
    const result = await handleStripeWebhook(req, res);
    if (!res.headersSent) res.json(result ?? { received: true });
  } catch (error) {
    console.error("[bechedaw] webhook error:", error?.message ?? error);
    if (!res.headersSent) sendError(res, "UPSTREAM_ERROR", "Webhook could not be processed.");
  }
};
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), stripeWebhook);
app.post("/payments/webhook", express.raw({ type: "application/json" }), stripeWebhook);

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.get("/api", (_req, res) => {
  res.json({ ok: true, service: "bechedaw-api", version: 1 });
});

/* Marketplace modules (mounted under /api, matching the frontend contract). */
app.use("/api/users", userRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/listings", listingRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/reviews", reviewRoutes);
app.use("/api/seller-applications", sellerApplicationRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/reports", reportRoutes);

/* Docx contract routes (mounted at root as specified, plus /api aliases). */
app.use("/products", productRoutes);
app.use("/api/products", productRoutes);
app.use("/payments", paymentRoutes);

/* 404 for unknown routes, using the shared error envelope. */
app.use((req, res) => {
  sendError(res, "INVALID_ID", `No route matches ${req.method} ${req.originalUrl}.`);
});

/* Central error handler: Express 5 forwards async rejections here. */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error("[bechedaw] unhandled error:", err?.message ?? err);
  if (res.headersSent) return;
  sendError(res, "SERVER_ERROR", "Something went wrong on our side. Please try again.");
});

export default app;
