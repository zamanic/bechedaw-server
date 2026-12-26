import { connectDB } from "../config/db.js";
import { sendError } from "../../lib/errors.js";

/**
 * Ensure MongoDB is connected before any module route runs (especially on
 * serverless platforms where the exported Express app serves without listen()).
 */
export async function databaseMiddleware(req, res, next) {
  try {
    await connectDB();
    next();
  } catch (error) {
    console.error("MongoDB connection error:", error?.message ?? error);
    return sendError(res, "SERVER_ERROR", "Database connection failed");
  }
}

export default databaseMiddleware;
