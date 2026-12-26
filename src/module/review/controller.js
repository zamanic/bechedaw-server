import { sendError } from "../../../lib/errors.js";
import { validateReview, readPagination, paginate } from "../../../lib/validate.js";
import { notify } from "../../../lib/notify.js";
import { toObjectId } from "../../config/db.js";
import {
  findOrderByObjectId,
  findReviewByOrder,
  insertReview,
  findReviewsByFilter,
  findReviewById,
  deleteReviewById,
} from "./model.js";

function shape(r) {
  return {
    id: String(r._id),
    orderId: r.orderId ? String(r.orderId) : "",
    listingId: r.listingId ? String(r.listingId) : "",
    rating: r.rating,
    comment: r.comment,
    reviewerId: r.reviewerId ?? r.buyerId,
    buyerId: r.buyerId,
    buyerName: r.buyerName ?? "",
    buyerImage: r.buyerImage ?? "",
    sellerId: r.sellerId ?? "",
    createdAt: r.createdAt ?? null,
  };
}

export async function createReview(req, res) {
  const { error, value } = validateReview(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  const orderId = toObjectId(value.orderId);
  if (!orderId) return sendError(res, "INVALID_ID", "That order id is not valid.");

  const order = await findOrderByObjectId(orderId);
  if (!order || order.buyerId !== req.user.id) {
    return sendError(res, "INVALID_ID", "Order not found.");
  }
  if (order.status !== "delivered") {
    return sendError(res, "CONFLICT", "You can review an order only after it is delivered.");
  }

  const existing = await findReviewByOrder(orderId);
  if (existing) return sendError(res, "CONFLICT", "You have already reviewed this order.");

  const now = new Date();
  const doc = {
    orderId,
    listingId: order.listingId,
    sellerId: order.sellerId,
    reviewerId: req.user.id,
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
    result = await insertReview(doc);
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
}

export async function getListingReviews(req, res) {
  const listingId = toObjectId(req.params.listingId);
  if (!listingId) return sendError(res, "INVALID_ID", "That listing id is not valid.");

  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 10 });
  const { rows, totalItems, average } = await findReviewsByFilter({ listingId }, page, pageSize, skip, true);

  res.json({
    ...paginate(rows.map(shape), { page, pageSize, totalItems }),
    average,
  });
}

export async function getMyReviews(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 10 });
  const { rows, totalItems } = await findReviewsByFilter({ buyerId: req.user.id }, page, pageSize, skip);
  res.json(paginate(rows.map(shape), { page, pageSize, totalItems }));
}

/** Seller's received reviews (`GET /api/reviews/seller`). */
export async function getSellerReceivedReviews(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 20 });
  const filter = { sellerId: req.user.id };
  const { rows, totalItems, average } = await findReviewsByFilter(filter, page, pageSize, skip, true);
  res.json({ ...paginate(rows.map(shape), { page, pageSize, totalItems }), average });
}

export async function removeReview(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That review id is not valid.");

  const review = await findReviewById(_id);
  if (!review) return sendError(res, "INVALID_ID", "Review not found.");
  if (review.buyerId !== req.user.id && req.user.role !== "admin") {
    return sendError(res, "FORBIDDEN", "You cannot delete this review.");
  }

  await deleteReviewById(_id);
  res.json({ ok: true });
}
