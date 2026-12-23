import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { validateSellerApplication, readPagination, paginate } from "../lib/validate.js";
import { verifyToken, verifyAdmin, userId } from "../middleware/verifyToken.js";
import { notify, notifyMany } from "../lib/notify.js";

/**
 * /api/seller-applications — "Become a Seller" flow.
 *
 * Submitting flips the account to `role: "seller"` with `sellerStatus:
 * "pending"`. Only an admin decision promotes it to `approved` (allowed to
 * create listings) or `rejected` (Verification Status page only).
 */

const router = Router();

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
    createdAt: a.createdAt ?? null,
    reviewedAt: a.reviewedAt ?? null,
  };
}

/* POST /api/seller-applications — apply (or re-apply after a rejection) */
router.post("/", verifyToken, async (req, res) => {
  if (req.user.role === "admin") {
    return sendError(res, "FORBIDDEN", "Administrator accounts cannot apply as sellers.");
  }
  if (req.user.role === "seller" && req.user.sellerStatus === "approved") {
    return sendError(res, "CONFLICT", "You are already an approved seller.");
  }
  if (req.user.role === "seller" && req.user.sellerStatus === "pending") {
    return sendError(res, "CONFLICT", "Your application is already under review.");
  }

  const { error, value } = validateSellerApplication(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  const now = new Date();
  await col("sellerApplications").updateOne(
    { userId: req.user.id },
    {
      $set: {
        userId: req.user.id,
        applicantName: req.user.name,
        applicantEmail: req.user.email,
        businessName: value.businessName,
        businessDescription: value.businessDescription,
        nidOrDocument: value.nidOrDocument,
        status: "pending",
        reviewNote: "",
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true }
  );

  await col("user").updateOne(
    { _id: toObjectId(req.user.id) },
    {
      $set: {
        role: "seller",
        sellerStatus: "pending",
        businessName: value.businessName,
        businessDescription: value.businessDescription,
        updatedAt: now,
      },
    }
  );

  const admins = await col("user")
    .find({ role: "admin" }, { projection: { _id: 1, email: 1 } })
    .toArray();
  await notifyMany(
    admins.map((a) => ({ userId: String(a._id), email: a.email })),
    {
      type: "seller_rejected",
      title: "New seller application",
      message: `${req.user.name} applied to sell on Bechedaw as “${value.businessName}”.`,
      link: "/dashboard/admin/sellers",
    }
  );

  const application = await col("sellerApplications").findOne({ userId: req.user.id });
  res.status(201).json({ application: shape(application) });
});

/* GET /api/seller-applications/me — my application + current status */
router.get("/me", verifyToken, async (req, res) => {
  const application = await col("sellerApplications").findOne({ userId: userId(req) });
  res.json({
    application: application ? shape(application) : null,
    sellerStatus: req.user.sellerStatus ?? null,
    role: req.user.role,
  });
});

/* GET /api/seller-applications — admin queue */
router.get("/", verifyAdmin, async (req, res) => {
  const { page, pageSize, skip } = readPagination(req.query, { defaultSize: 12 });
  const filter = {};
  if (req.query.status) filter.status = String(req.query.status);

  const [rows, totalItems] = await Promise.all([
    col("sellerApplications").find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).toArray(),
    col("sellerApplications").countDocuments(filter),
  ]);

  const ids = rows.map((r) => toObjectId(r.userId)).filter(Boolean);
  const users = ids.length
    ? await col("user").find({ _id: { $in: ids } }, { projection: { name: 1, email: 1 } }).toArray()
    : [];
  const byId = new Map(users.map((u) => [String(u._id), u]));

  res.json(paginate(rows.map((r) => shape(r, byId.get(String(r.userId)))), { page, pageSize, totalItems }));
});

/* PATCH /api/seller-applications/:id — admin approve / reject */
router.patch("/:id", verifyAdmin, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That application id is not valid.");

  const application = await col("sellerApplications").findOne({ _id });
  if (!application) return sendError(res, "INVALID_ID", "Application not found.");

  const approve = req.body?.approve !== false;
  const reviewNote = String(req.body?.reviewNote ?? "").slice(0, 240);
  const status = approve ? "approved" : "rejected";
  const now = new Date();

  await col("sellerApplications").updateOne(
    { _id },
    { $set: { status, reviewNote, reviewedAt: now, updatedAt: now } }
  );

  const userPatch = {
    sellerStatus: status,
    updatedAt: now,
  };
  if (approve) {
    userPatch.role = "seller";
    userPatch.businessName = application.businessName;
    userPatch.businessDescription = application.businessDescription;
  }
  await col("user").updateOne({ _id: toObjectId(application.userId) }, { $set: userPatch });

  await notify({
    userId: application.userId,
    type: approve ? "seller_approved" : "seller_rejected",
    title: approve ? "You are now an approved seller" : "Seller application rejected",
    message: approve
      ? "Your seller account is approved. Open your dashboard to publish your first listing."
      : `Your application was rejected. ${reviewNote || "You can update your details and apply again."}`,
    link: approve ? "/dashboard/seller/listings" : "/become-a-seller",
    email: application.applicantEmail,
  });

  const updated = await col("sellerApplications").findOne({ _id });
  res.json({ application: shape(updated) });
});

export default router;
