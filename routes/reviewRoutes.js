import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { validateReview, readPagination, paginate } from "../lib/validate.js";
import { verifyToken } from "../middleware/verifyToken.js";
import { notify } from "../lib/notify.js";

/**
 * /api/reviews — BINV-007: exactly ONE review per delivered order, written by
 * that order's buyer. Nothing else may create a review.
 */

const router = Router();

function shape(r) {
  return {
    id: String(r._id),
    orderId: r.orderId ? String(r.orderId) : "",
    listingId: r.listingId ? String(r.listingId) : "",
    rating: r.rating,
    comment: r.comment,
    buyerId: r.buyerId,
    buyerName: r.buyerName ?? "",
    buyerImage: r.buyerImage ?? "",
    createdAt: r.createdAt ?? null,
  };
}

/* POST /api/reviews — buyer reviews a delivered order (once) */
router.post("/", verifyToken, async (req, res) => {
  const { error, value } = validateReview(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  const orderId = toObjectId(value.orderId);
  if (!orderId) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await col("orders").findOne({ _id: orderId });
  if (!order || order.buyerId !== req.user.id) {
    return sendError(res, "INVALID_ID", "Order not found.");
  }
  if (order.status !== "delivered") {
    return sendError(res, "CONFLICT", "You can review an order only after it is delivered.");
  }

  const existing = await col("reviews").findOne({ orderId });
  if (existing) return sendError(res, "CONFLICT", "You have already reviewed this order.");

  const now = new Date();
  const doc = {
    orderId,
    listingId: order.listingId,
    sellerId: order.sellerId,
    buyerId: req.user.id,
    buyerName: req.user.name,
    buyerImage: req.user.image,
    rating: value.rating,
    comment: value.comment,
    createdAt: now,
    updatedAt: now,
  };

  let result;
  try {
    result = await col("reviews").insertOne(doc);
  } catch (err) {
    if (err?.code === 11000) return sendError(res, "CONFLICT", "You have already reviewed this order.");
    throw err;
  }

  await notify({
    userId: order.sellerId,
    type: "review",
    title: "New review received",
    message: `${req.user.name} rated “${order.listingSnapshot?.title}” ${value.rating}/5.`,
    link: `/listings/${order.listingId}`,
    email: order.sellerEmail,
  });

  res.status(201).json({ review: shape({ ...doc, _id: result.insertedId }) });
});

/* GET /api/reviews/listing/:listingId — public reviews for a listing */
router.get("/listing/:listingId", async (req, res) => {
  const listingId = toObjectId(req.params.listingId);
  if (!listingId) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 10 });
  const filter = { listingId };

  const [rows, totalItems, agg] = await Promise.all([
    col("reviews").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("reviews").countDocuments(filter),
    col("reviews").aggregate([{ $match: filter }, { $group: { _id: null, avg: { $avg: "$rating" } } }]).toArray(),
  ]);

  res.json({
    ...paginate(rows.map(shape), { page, pageSize, totalItems }),
    average: Number((agg[0]?.avg ?? 0).toFixed(2)),
  });
});

/* GET /api/reviews/me — reviews the signed-in user has written */
router.get("/me", verifyToken, async (req, res) => {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 10 });
  const filter = { buyerId: req.user.id };

  const [rows, totalItems] = await Promise.all([
    col("reviews").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("reviews").countDocuments(filter),
  ]);
  res.json(paginate(rows.map(shape), { page, pageSize, totalItems }));
});

/* DELETE /api/reviews/:id — author or admin */
router.delete("/:id", verifyToken, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That review id is not valid.");

  const review = await col("reviews").findOne({ _id });
  if (!review) return sendError(res, "INVALID_ID", "Review not found.");
  if (review.buyerId !== req.user.id && req.user.role !== "admin") {
    return sendError(res, "FORBIDDEN", "You cannot delete this review.");
  }

  await col("reviews").deleteOne({ _id });
  res.json({ ok: true });
});

export default router;
