import { sendError } from "../../lib/errors.js";

/**
 * Admin permission gate (Helper Instructions §8.3).
 *
 * This middleware does NOT verify the token itself. On a protected route,
 * `verifyToken` must run before it (`router.get("/", verifyToken, verifyAdmin, ...)`)
 * so `req.user` is already populated.
 */
export function verifyAdmin(req, res, next) {
  if (!req.user) {
    return sendError(res, "UNAUTHORIZED", "Please log in first");
  }

  if (req.user.role !== "admin") {
    return sendError(res, "FORBIDDEN", "Admin access is required");
  }

  next();
}

export default verifyAdmin;
