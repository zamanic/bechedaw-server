import { sendError } from "../../../lib/errors.js";
import { readPagination, paginate } from "../../../lib/validate.js";
import { notifyMany } from "../../../lib/notify.js";
import { toObjectId } from "../../config/db.js";
import {
  findReportableListing,
  findPendingReportByUser,
  insertReport,
  findReportsPage,
  findReportById,
  updateReportStatus,
  findAdminRecipients,
} from "./model.js";

function shape(r) {
  return {
    id: String(r._id),
    listingId: String(r.listingId ?? ""),
    listingTitle: r.listingTitle ?? "",
    listingImage: r.listingImage ?? "",
    sellerId: r.sellerId ?? "",
    reporterId: r.reporterId ?? "",
    reporterName: r.reporterName ?? "",
    reason: r.reason ?? "",
    status: r.status ?? "pending",
    resolutionNote: r.resolutionNote ?? "",
    createdAt: r.createdAt ?? null,
    resolvedAt: r.resolvedAt ?? null,
  };
}

export async function createReport(req, res) {
  const listing = await findReportableListing(String(req.body?.listingId ?? ""));
  if (!listing) return sendError(res, "INVALID_ID", "That listing could not be found.");
  if (listing.sellerId === req.user.id) return sendError(res, "VALIDATION", "You cannot report your own listing.");

  const reason = String(req.body?.reason ?? "").trim().slice(0, 400);
  if (reason.length < 4) return sendError(res, "VALIDATION", "Please give a short reason for your report (at least 4 characters).");

  const existing = await findPendingReportByUser(listing._id, req.user.id);
  if (existing) return sendError(res, "CONFLICT", "You have already reported this listing. An admin is reviewing it.");

  const now = new Date();
  const doc = {
    listingId: listing._id,
    listingTitle: listing.title ?? "",
    listingImage: listing.images?.[0] ?? "",
    sellerId: listing.sellerId ?? "",
    reporterId: req.user.id,
    reporterName: req.user.name ?? "",
    reporterEmail: req.user.email ?? "",
    reason,
    status: "pending",
    resolutionNote: "",
    createdAt: now,
    updatedAt: now,
  };

  const result = await insertReport(doc);

  const admins = await findAdminRecipients();
  await notifyMany(
    admins.map((a) => ({ userId: String(a._id), email: a.email })),
    {
      type: "order_status",
      title: "New listing report",
      message: `${req.user.name || "A member"} reported “${listing.title}”: ${reason}`,
      link: "/dashboard/admin?tab=reports",
    }
  );

  res.status(201).json({ report: shape({ ...doc, _id: result.insertedId }) });
}

export async function getReports(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 15 });
  const filter = {};
  if (req.query.status && ["pending", "resolved", "dismissed"].includes(String(req.query.status))) {
    filter.status = String(req.query.status);
  }

  const [rows, totalItems, pendingCount] = await findReportsPage(filter, skip, pageSize);
  res.json({ ...paginate(rows.map(shape), { page, pageSize, totalItems }), pendingCount });
}

export async function updateReport(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That report id is not valid.");

  const existing = await findReportById(_id);
  if (!existing) return sendError(res, "INVALID_ID", "Report not found.");

  const nextStatus = String(req.body?.status ?? "");
  if (!["pending", "resolved", "dismissed"].includes(nextStatus)) {
    return sendError(res, "VALIDATION", "Status must be pending, resolved or dismissed.");
  }

  await updateReportStatus(_id, {
    status: nextStatus,
    resolutionNote: String(req.body?.resolutionNote ?? "").slice(0, 300),
    resolvedAt: nextStatus === "pending" ? null : new Date(),
  });

  const updated = await findReportById(_id);
  res.json({ report: shape(updated) });
}
