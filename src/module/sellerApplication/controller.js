import { sendError } from "../../../lib/errors.js";
import { validateSellerApplication, readPagination, paginate } from "../../../lib/validate.js";
import { notify, notifyMany } from "../../../lib/notify.js";
import { toObjectId } from "../../config/db.js";
import { userId } from "../../middleware/verifyToken.js";
import {
  upsertUserApplication,
  updateUserByObjectId,
  findAdminUsers,
  findApplicationByUserId,
  findApplicationById,
  findApplicationsPage,
  findUsersByIds,
  updateApplicationById,
} from "./model.js";

function shape(a, user = null) {
  return {
    id: String(a._id),
    userId: a.userId,
    applicantName: user?.name ?? a.applicantName ?? "",
    applicantEmail: user?.email ?? a.applicantEmail ?? "",
    businessName: a.businessName,
    businessDescription: a.businessDescription,
    nidOrDocument: a.nidOrDocument,
    status: a.status,
    reviewNote: a.reviewNote ?? "",
    reviewedBy: a.reviewedBy ?? null,
    createdAt: a.createdAt ?? null,
    reviewedAt: a.reviewedAt ?? null,
  };
}

export async function submitApplication(req, res) {
  if (req.user.role === "admin") {
    return sendError(res, "FORBIDDEN", "Administrator accounts cannot apply as sellers.");
  }
  if (req.user.role === "seller" && req.user.sellerStatus === "approved") {
    return sendError(res, "CONFLICT", "You are already an approved seller.");
  }
  if (req.user.sellerStatus === "pending" || (await findApplicationByUserId(req.user.id))?.status === "pending") {
    return sendError(res, "CONFLICT", "Your application is already under review.");
  }

  const { error, value } = validateSellerApplication(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  const now = new Date();
  await upsertUserApplication(req.user.id, {
    userId: req.user.id,
    applicantName: req.user.name,
    applicantEmail: req.user.email,
    businessName: value.businessName,
    businessDescription: value.businessDescription,
    nidOrDocument: value.nidOrDocument,
    status: "pending",
    reviewNote: "",
    updatedAt: now,
  });

  // Upgrade flow (Assignment 10 §Auth 3): a buyer stays role "user" while their
  // application is pending; role becomes "seller" only when an admin approves it.
  // Sellers who registered with "I want to Sell" already hold role "seller" + pending.
  const userPatch = {
    businessName: value.businessName,
    businessDescription: value.businessDescription,
  };
  if (req.user.role === "seller") userPatch.sellerStatus = "pending";
  await updateUserByObjectId(toObjectId(req.user.id), userPatch);

  const admins = await findAdminUsers();
  await notifyMany(
    admins.map((a) => ({ userId: String(a._id), email: a.email })),
    {
      type: "seller_approved",
      title: "New seller application",
      message: `${req.user.name} applied to sell on Bechedaw as “${value.businessName}”.`,
      link: "/dashboard/admin?tab=applications",
    }
  );

  const application = await findApplicationByUserId(req.user.id);
  res.status(201).json({ application: shape(application) });
}

export async function getMyApplication(req, res) {
  const application = await findApplicationByUserId(userId(req));
  res.json({
    application: application ? shape(application) : null,
    sellerStatus: application?.status ?? req.user.sellerStatus ?? null,
    role: req.user.role,
  });
}

export async function getApplications(req, res) {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 12 });
  const filter = {};
  if (req.query.status) filter.status = String(req.query.status);

  const [rows, totalItems] = await findApplicationsPage(filter, skip, pageSize);
  const ids = rows.map((r) => toObjectId(r.userId)).filter(Boolean);
  const users = await findUsersByIds(ids);
  const byId = new Map(users.map((u) => [String(u._id), u]));

  res.json(paginate(rows.map((r) => shape(r, byId.get(String(r.userId)))), { page, pageSize, totalItems }));
}

export async function reviewApplication(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That application id is not valid.");

  const application = await findApplicationById(_id);
  if (!application) return sendError(res, "INVALID_ID", "Application not found.");

  const approve = req.body?.approve !== false;
  const reviewNote = String(req.body?.reviewNote ?? "").slice(0, 240);
  const status = approve ? "approved" : "rejected";
  const now = new Date();

  await updateApplicationById(_id, { status, reviewNote, reviewedAt: now, reviewedBy: req.user.id });

  // Approval promotes to role "seller" + approved; rejection keeps/returns the
  // account to a regular buyer (role "user") with sellerStatus "rejected".
  const userPatch = { role: approve ? "seller" : "user", sellerStatus: status };
  if (approve) {
    userPatch.businessName = application.businessName;
    userPatch.businessDescription = application.businessDescription;
  }
  await updateUserByObjectId(toObjectId(application.userId), userPatch);

  await notify({
    userId: application.userId,
    type: approve ? "seller_approved" : "seller_rejected",
    title: approve ? "You are now an approved seller" : "Seller application rejected",
    message: approve
      ? "Your seller account is approved. Open your dashboard to publish your first listing."
      : `Your application was rejected. ${reviewNote || "You can update your details and apply again."}`,
    link: approve ? "/dashboard/seller?tab=listings" : "/become-a-seller",
    email: application.applicantEmail,
  });

  const updated = await findApplicationById(_id);
  res.json({ application: shape(updated) });
}
