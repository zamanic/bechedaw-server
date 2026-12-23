import { Router } from "express";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";
import { validateCategory } from "../lib/validate.js";
import { verifyAdmin } from "../middleware/verifyToken.js";

/** /api/categories — public list + admin CRUD (CONTRACT §6.1). */

const router = Router();

function slugify(name) {
  return String(name).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

async function withListingCounts(match) {
  return col("categories")
    .aggregate([
      { $match: match },
      {
        $lookup: {
          from: "listings",
          let: { cid: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$categoryId", "$$cid"] },
                    { $eq: ["$status", "active"] },
                    { $ne: ["$isDeleted", true] },
                  ],
                },
              },
            },
            { $count: "n" },
          ],
          as: "counts",
        },
      },
      { $addFields: { listingCount: { $ifNull: [{ $arrayElemAt: ["$counts.n", 0] }, 0] } } },
      { $project: { counts: 0 } },
      { $sort: { name: 1 } },
    ])
    .toArray();
}

function shape(c) {
  return {
    id: String(c._id),
    name: c.name,
    slug: c.slug,
    description: c.description ?? "",
    image: c.image ?? "",
    isActive: c.isActive !== false,
    listingCount: c.listingCount ?? 0,
    createdAt: c.createdAt ?? null,
  };
}

/* GET /api/categories — public (active only) */
router.get("/", async (req, res) => {
  const all = String(req.query.all) === "true";
  const docs = await withListingCounts(all ? {} : { isActive: true });
  res.json({ data: docs.map(shape) });
});

/* GET /api/categories/:id — by id or slug */
router.get("/:id", async (req, res) => {
  const { id } = req.params;
  const _id = toObjectId(id);
  const docs = await withListingCounts(_id ? { _id } : { slug: id });
  if (!docs.length) return sendError(res, "INVALID_ID", "Category not found.");
  res.json({ category: shape(docs[0]) });
});

/* POST /api/categories — admin */
router.post("/", verifyAdmin, async (req, res) => {
  const { error, value } = validateCategory(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  const slug = slugify(value.name);
  const existing = await col("categories").findOne({ $or: [{ name: value.name }, { slug }] });
  if (existing) return sendError(res, "CONFLICT", "A category with that name already exists.");

  const doc = { ...value, slug, createdAt: new Date() };
  const result = await col("categories").insertOne(doc);
  res.status(201).json({ category: shape({ ...doc, _id: result.insertedId, listingCount: 0 }) });
});

/* PATCH /api/categories/:id — admin */
router.patch("/:id", verifyAdmin, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That category id is not valid.");
  const { error, value } = validateCategory({ ...req.body, isActive: req.body.isActive });
  if (error) return sendError(res, "VALIDATION", error);

  const slug = slugify(value.name);
  const clash = await col("categories").findOne({ _id: { $ne: _id }, $or: [{ name: value.name }, { slug }] });
  if (clash) return sendError(res, "CONFLICT", "Another category already uses that name.");

  await col("categories").updateOne({ _id }, { $set: { ...value, slug, updatedAt: new Date() } });
  const docs = await withListingCounts({ _id });
  res.json({ category: shape(docs[0]) });
});

/* DELETE /api/categories/:id — admin; blocked when listings reference it (BINV-009) */
router.delete("/:id", verifyAdmin, async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That category id is not valid.");

  const attached = await col("listings").countDocuments({ categoryId: _id, isDeleted: { $ne: true } });
  if (attached > 0) {
    return sendError(
      res,
      "CONFLICT",
      `This category still has ${attached} listing(s). Move or remove them first.`
    );
  }
  const result = await col("categories").deleteOne({ _id });
  if (!result.deletedCount) return sendError(res, "INVALID_ID", "Category not found.");
  res.json({ ok: true, deleted: String(_id) });
});

export default router;
