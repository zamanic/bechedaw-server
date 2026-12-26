import { createRemoteJWKSet, jwtVerify } from "jose";
import { col, toObjectId } from "../config/db.js";
import { sendError } from "../../lib/errors.js";

/**
 * Reusable JWT verification middleware (JWKS from the BetterAuth client).
 *
 * Verifies `Authorization: Bearer <jwt>` against `${CLIENT_URL}/api/auth/jwks`,
 * then reads the live user projection so role, sellerStatus and isBanned are
 * always current. Attaches `req.user` with both `id` and payload fields.
 */

let JWKS;

function getJWKS() {
  if (JWKS) return JWKS;

  if (!process.env.CLIENT_URL) {
    throw new Error("CLIENT_URL is not configured");
  }

  const clientURL = process.env.CLIENT_URL.replace(/\/+$/, "");
  JWKS = createRemoteJWKSet(new URL(`${clientURL}/api/auth/jwks`));
  return JWKS;
}

function readBearer(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return "";
  const [scheme, token] = authHeader.split(" ");
  if (scheme !== "Bearer" || !token) return "";
  return token;
}

/** Verify token and load the live user; returns null and responds on failure. */
async function authenticate(req, res) {
  const token = readBearer(req);
  if (!token) {
    sendError(res, "UNAUTHORIZED", "Authorization token is required (Use: Bearer <token>)");
    return null;
  }

  let payload;
  try {
    ({ payload } = await jwtVerify(token, getJWKS(), {
      issuer: process.env.CLIENT_URL.replace(/\/+$/, ""),
      audience: process.env.CLIENT_URL.replace(/\/+$/, ""),
    }));
  } catch (error) {
    console.error("JWT verification failed:", error?.message ?? error);
    sendError(res, "UNAUTHORIZED", "Invalid or expired token");
    return null;
  }

  try {
    const byId = toObjectId(payload.sub);
    const user = await col("users").findOne(
      byId ? { _id: byId } : { email: String(payload.email ?? "") },
      { projection: { role: 1, sellerStatus: 1, isBanned: 1, email: 1, name: 1, image: 1 } }
    );

    if (!user) {
      sendError(res, "UNAUTHORIZED", "Your account could not be found. Please sign in again.");
      return null;
    }

    if (user.isBanned) {
      sendError(res, "ACCOUNT_BANNED", "This account has been suspended. Contact support.");
      return null;
    }

    req.user = {
      ...payload,
      id: String(user._id),
      sub: String(user._id),
      email: user.email ?? String(payload.email ?? ""),
      name: user.name ?? String(payload.name ?? ""),
      image: user.image ?? "",
      role: user.role ?? "user",
      sellerStatus: user.sellerStatus ?? null,
      isBanned: Boolean(user.isBanned),
    };

    return req.user;
  } catch (error) {
    console.error("[bechedaw] auth lookup failed:", error?.message ?? error);
    sendError(res, "SERVER_ERROR", "Could not verify your session. Please try again.");
    return null;
  }
}

export async function verifyToken(req, res, next) {
  const user = await authenticate(req, res);
  if (!user) return;
  next();
}

/** Like verifyToken, but anonymous requests pass with req.user = null. */
export async function optionalVerifyToken(req, res, next) {
  if (!readBearer(req)) {
    req.user = null;
    return next();
  }
  const user = await authenticate(req, res);
  if (!user) return;
  next();
}

/**
 * Role gate meant to run AFTER verifyToken (req.user already populated).
 * @param {"user"|"seller"|"admin"} role
 */
export function verifyRole(role, label = role) {
  return function (req, res, next) {
    if (!req.user) return sendError(res, "UNAUTHORIZED", "Please log in first");
    if (req.user.role !== role) {
      return sendError(res, "FORBIDDEN", `Only ${label} accounts can perform this action.`);
    }
    return next();
  };
}

export const requireUser = verifyToken;

/**
 * Seller permission gate (after verifyToken). Approved sellers pass; pending
 * or rejected seller accounts receive 403 SELLER_NOT_APPROVED.
 */
export function verifyApprovedSeller(req, res, next) {
  if (!req.user) return sendError(res, "UNAUTHORIZED", "Please log in first");
  if (req.user.role !== "seller") {
    return sendError(res, "FORBIDDEN", "Only sellers can perform this action.");
  }
  if (req.user.sellerStatus !== "approved") {
    return sendError(
      res,
      "SELLER_NOT_APPROVED",
      "Your seller account is not approved yet. Check your application status."
    );
  }
  return next();
}

export function userId(req) {
  return String(req.user?.id ?? req.user?.sub ?? "");
}
