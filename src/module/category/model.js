import { col, toObjectId } from "../../config/db.js";

/** Category database queries. */

export function findCategoriesWithCounts(match) {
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

export function findCategoryByIdOrSlug(id) {
  const _id = toObjectId(id);
  return _id ? { _id } : { slug: id };
}

export function findCategoryClash({ name, slug, excludeId }) {
  const filter = { $or: [{ name }, { slug }] };
  if (excludeId) filter._id = { $ne: excludeId };
  return col("categories").findOne(filter);
}

export function insertCategory(doc) {
  return col("categories").insertOne(doc);
}

export function updateCategoryById(_id, patch) {
  return col("categories").updateOne({ _id }, { $set: { ...patch, updatedAt: new Date() } });
}

export function countListingsInCategory(_id) {
  return col("listings").countDocuments({ categoryId: _id, isDeleted: { $ne: true } });
}

export function deleteCategoryById(_id) {
  return col("categories").deleteOne({ _id });
}
