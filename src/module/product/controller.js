import {
  createProductInDB,
  getAllProductsFromDB,
  getProductByIdFromDB,
  updateProductInDB,
  deleteProductFromDB,
} from "./model.js";
import { toObjectId } from "../../config/db.js";

/** Product CRUD controllers — request validation + response, DB via model only. */

function isValidProductId(id) {
  return /^[0-9a-fA-F]{24}$/.test(String(id));
}

export async function createProduct(req, res) {
  try {
    if (
      !req.body ||
      typeof req.body !== "object" ||
      Array.isArray(req.body) ||
      Object.keys(req.body).length === 0
    ) {
      return res.status(400).json({ message: "Product data is required" });
    }

    const productData = {
      ...req.body,
      createdAt: new Date(),
    };

    const result = await createProductInDB(productData);

    return res.status(201).json({
      success: true,
      message: "Product created successfully",
      insertedId: result.insertedId,
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to create product", error: error.message });
  }
}

export async function getAllProducts(req, res) {
  try {
    const products = await getAllProductsFromDB();
    return res.status(200).json(products);
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch products", error: error.message });
  }
}

export async function getProductById(req, res) {
  try {
    const { id } = req.params;

    if (!isValidProductId(id)) {
      return res.status(400).json({ message: "Invalid Product ID" });
    }

    const product = await getProductByIdFromDB(toObjectId(id));
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    return res.status(200).json(product);
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch product", error: error.message });
  }
}

export async function updateProduct(req, res) {
  try {
    const { id } = req.params;

    if (!isValidProductId(id)) {
      return res.status(400).json({ message: "Invalid Product ID" });
    }

    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      return res.status(400).json({ message: "Valid update data is required" });
    }

    const { _id, createdAt, updatedAt, ...updateData } = req.body;
    void _id;
    void createdAt;
    void updatedAt;

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ message: "At least one field is required to update" });
    }

    updateData.updatedAt = new Date();

    const result = await updateProductInDB(toObjectId(id), updateData);
    if (result.matchedCount === 0) {
      return res.status(404).json({ message: "Product not found" });
    }

    return res.status(200).json({
      success: true,
      message: "Product updated successfully",
      modifiedCount: result.modifiedCount,
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to update product", error: error.message });
  }
}

export async function deleteProduct(req, res) {
  try {
    const { id } = req.params;

    if (!isValidProductId(id)) {
      return res.status(400).json({ message: "Invalid Product ID" });
    }

    const result = await deleteProductFromDB(toObjectId(id));
    if (result.deletedCount === 0) {
      return res.status(404).json({ message: "Product not found" });
    }

    return res.status(200).json({
      success: true,
      message: "Product deleted successfully",
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to delete product", error: error.message });
  }
}
