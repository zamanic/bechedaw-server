import { createRemoteJWKSet, jwtVerify } from "jose";
import { col, toObjectId } from "../lib/mongo.js";
import { sendError } from "../lib/errors.js";

/**
 * The single reusable auth middleware (Challenge 3 — backend half).
 *
 * BetterAuth signs short-lived JWTs on the Next.js side and publishes the
 * public keys at `${CLIENT_URL}/api/auth/jwks`. This server never holds a
 * shared secret — it only ever verifies. After the signature checks out we do
 * ONE live projection of the user so `role`, `sellerStatus` and `isBanned` are
 * always current (a token minted before a ban must not keep working).
 *
 * See `.project/CONTRACT.md` §5. Every protected route MUST reuse this module.
 */

const CLIENT_URL = (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");

const JWKS = createRemoteJWKSet(new URL(`${CLIENT_URL}/api/auth/jwks`));

/** Pull `Bearer <jwt>` out of the Authorization header (or ""). */
function readBearer(req) {
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

/**
 * Verify the bearer token and attach a *live* user record to `req.user`:
 *   { id, email, name, image, role, sellerStatus, isBanned, ... }
 *
 * 401 for a missing / malformed / expired / wrongly-signed token.
 * 403 ACCOUNT_BANNED for a banned account (checked on every call).
 */
export async function verifyToken(req, res, next) {
  const token = readBearer(req);
  if (!token) {
    return sendError(res, "UNAUTHORIZED", "You need to sign in to continue.");
  }

  let payload;
  try {
    ({ payload } = await jwtVerify(token, JWKS, {
      issuer: CLIENT_URL,
      audience: CLIENT_URL,
    }));
  } catch {
    return sendError(res, "UNAUTHORIZED", "Your session has expired. Please sign in again.");
  }

  try {
    const byId = toObjectId(payload.sub);
    const user = await col("user").findOne(
      byId ? { _id: byId } : { email: String(payload.email ?? "") },
      { projection: { role: 1, sellerStatus: 1, isBanned: 1, email: 1, name: 1, image: 1 } }
    );

    if (!user) {
      return sendError(res, "UNAUTHORIZED", "Your account could not be found. Please sign in again.");
    }

    if (user.isBanned) {
      return sendError(res, "ACCOUNT_BANNED", "This account has been suspended. Contact support.");
    }

    req.user = {
      id: String(user._id),
      email: user.email ?? String(payload.email ?? ""),
      name: user.name ?? String(payload.name ?? ""),
      image: user.image ?? "",
      role: user.role ?? "user",
      sellerStatus: user.sellerStatus ?? null,
      isBanned: Boolean(user.isBanned),
    };

    return next();
  } catch (error) {
    console.error("[bechedaw] auth lookup failed:", error?.message ?? error);
    return sendError(res, "SERVER_ERROR", "Could not verify your session. Please try again.");
  }
}

/**
 * `verifyToken` plus a role gate — wrong role gets 403, never 401.
 * @param {"user"|"seller"|"admin"} role
 * @param {string} label used in the error message
 */
export function verifyRole(role, label = role) {
  return async function (req, res, next) {
    await verifyToken(req, res, () => {
      if (req.user?.role !== role) {
        return sendError(res, "FORBIDDEN", `Only ${label} accounts can perform this action.`);
      }
      return next();
    });
  };
}

/** Buyer / any signed-in user. */
export const requireUser = verifyToken;
export const verifyUser = verifyToken;

/** Admin only. */
export const verifyAdmin = verifyRole("admin", "administrator");

/**
 * Seller only, and only when the application is approved.
 * 403 SELLER_NOT_APPROVED keeps a pending / rejected seller off seller routes.
 */
export async function verifyApprovedSeller(req, res, next) {
  await verifyToken(req, res, () => {
    if (req.user?.role !== "seller") {
      return sendError(res, "FORBIDDEN", "Only sellers can perform this action.");
    }
    if (req.user?.sellerStatus !== "approved") {
      return sendError(
        res,
        "SELLER_NOT_APPROVED",
        "Your seller account is not approved yet. Check your application status."
      );
    }
    return next();
  });
}

/** The signed-in user's id as a string. */
export function userId(req) {
  return String(req.user?.id ?? "");
}
