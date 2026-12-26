import { sendError } from "../../../lib/errors.js";
import { validateCategory } from "../../../lib/validate.js";
import { toObjectId } from "../../config/db.js";
import {
  findCategoriesWithCounts,
  findCategoryClash,
  insertCategory,
  updateCategoryById,
  countListingsInCategory,
  deleteCategoryById,
} from "./model.js";

function slugify(name) {
  return String(name).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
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

export async function getCategories(req, res) {
  const all = String(req.query.all) === "true";
  const docs = await findCategoriesWithCounts(all ? {} : { isActive: true });
  res.json({ data: docs.map(shape) });
}

export async function getCategoryById(req, res) {
  const _id = toObjectId(req.params.id);
  const docs = await findCategoriesWithCounts(_id ? { _id } : { slug: String(req.params.id) });
  if (!docs.length) return sendError(res, "INVALID_ID", "Category not found.");
  res.json({ category: shape(docs[0]) });
}

export async function createCategory(req, res) {
  const { error, value } = validateCategory(req.body);
  if (error) return sendError(res, "VALIDATION", error);

  const slug = slugify(value.name);
  const existing = await findCategoryClash({ name: value.name, slug });
  if (existing) return sendError(res, "CONFLICT", "A category with that name already exists.");

  const doc = { ...value, slug, createdAt: new Date() };
  const result = await insertCategory(doc);
  res.status(201).json({ category: shape({ ...doc, _id: result.insertedId, listingCount: 0 }) });
}

export async function updateCategory(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That category id is not valid.");
  const { error, value } = validateCategory({ ...req.body, isActive: req.body?.isActive });
  if (error) return sendError(res, "VALIDATION", error);

  const slug = slugify(value.name);
  const clash = await findCategoryClash({ name: value.name, slug, excludeId: _id });
  if (clash) return sendError(res, "CONFLICT", "Another category already uses that name.");

  await updateCategoryById(_id, { ...value, slug });
  const docs = await findCategoriesWithCounts({ _id });
  res.json({ category: shape(docs[0]) });
}

export async function removeCategory(req, res) {
  const _id = toObjectId(req.params.id);
  if (!_id) return sendError(res, "INVALID_ID", "That category id is not valid.");

  const attached = await countListingsInCategory(_id);
  if (attached > 0) {
    return sendError(
      res,
      "CONFLICT",
      `This category still has ${attached} listing(s). Move or remove them first.`
    );
  }
  const result = await deleteCategoryById(_id);
  if (!result.deletedCount) return sendError(res, "INVALID_ID", "Category not found.");
  res.json({ ok: true, deleted: String(_id) });
}
