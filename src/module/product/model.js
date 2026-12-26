import { getDB } from "../../config/db.js";

/**
 * Reference `product` module from Helper Instructions §9.1.
 * Only database queries live here — never Express req or res.
 */

function productCollection() {
  return getDB().collection("products");
}

export function createProductInDB(productData) {
  return productCollection().insertOne(productData);
}

export function getAllProductsFromDB() {
  return productCollection().find().sort({ createdAt: -1 }).toArray();
}

export function getProductByIdFromDB(objectId) {
  return productCollection().findOne({ _id: objectId });
}

export function updateProductInDB(objectId, updateData) {
  return productCollection().updateOne(
    { _id: objectId },
    { $set: updateData }
  );
}

export function deleteProductFromDB(objectId) {
  return productCollection().deleteOne({ _id: objectId });
}
