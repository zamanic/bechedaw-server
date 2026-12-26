/**
 * Strict boundary validators (CONTRACT §4 / BINV-001).
 *
 * Every route validates `req.body` BEFORE touching Mongo, and the server always
 * owns `price / status / sellerId / views / isFeatured / amount / role /
 * sellerStatus`. A validator returns `{ error }` on failure or `{ value }` on
 * success — the route decides the status code (always 400 VALIDATION).
 */

export const CONDITIONS = ["new", "like-new", "used", "refurbished"];
export const ORDER_STATUS = ["pending", "confirmed", "shipped", "delivered", "cancelled", "refunded"];
export const PAYMENT_STATUS = ["unpaid", "paid", "failed", "refunded"];
export const LISTING_STATUS = ["pending", "approved", "rejected", "sold", "active"];
export const APPLICATION_STATUS = ["pending", "approved", "rejected"];
export const NOTIFICATION_TYPES = [
  "listing_approved",
  "listing_rejected",
  "seller_approved",
  "seller_rejected",
  "order_placed",
  "payment_success",
  "order_status",
  "price_drop",
  "review",
];

/** Bangladesh market locations used by the seed + listing form. */
export const BD_LOCATIONS = [
  "Dhaka",
  "Chattogram",
  "Sylhet",
  "Khulna",
  "Rajshahi",
  "Barishal",
  "Rangpur",
  "Mymensingh",
  "Cox's Bazar",
];

const isPlainObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

function asString(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

/** Basic email shape check (BetterAuth owns real validation). */
export function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(asString(value));
}

/** Escape user text before it goes into a `$regex` search. */
export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Validate a listing create/update payload.
 * `price` is required on create; on update it is optional (owner-only edits).
 */
export function validateListing(body, { partial = false } = {}) {
  if (!isPlainObject(body)) return { error: "A listing payload is required." };
  const out = {};

  const title = asString(body.title);
  if (!title || title.length < 4 || title.length > 120) {
    return { error: "Title must be between 4 and 120 characters." };
  }
  out.title = title;

  const description = asString(body.description);
  if (!description || description.length < 20) {
    return { error: "Description must be at least 20 characters." };
  }
  out.description = description;

  const images = Array.isArray(body.images)
    ? body.images.map(asString).filter(Boolean)
    : [];
  if (images.length < 1 || images.length > 8) {
    return { error: "Provide between 1 and 8 listing images." };
  }
  out.images = images;

  const price = Number(body.price);
  if (!Number.isFinite(price) || price <= 0 || price > 100_000_000) {
    return { error: "Price must be a positive number in BDT." };
  }
  out.price = Math.round(price);

  const categoryId = asString(body.categoryId);
  if (!categoryId) return { error: "A category is required." };
  out.categoryId = categoryId;

  if (!CONDITIONS.includes(body.condition)) {
    return { error: `Condition must be one of: ${CONDITIONS.join(", ")}.` };
  }
  out.condition = body.condition;

  const location = asString(body.location);
  if (!location) return { error: "A location is required." };
  out.location = location;

  const tags = Array.isArray(body.tags) ? body.tags.map(asString).filter(Boolean).slice(0, 10) : [];
  out.tags = tags;

  const specs = isPlainObject(body.specs) ? body.specs : {};
  out.specs = specs;

  if (partial) delete out.price;
  return { value: out };
}

/** Validate a shipping-address-bearing order payload. */
export function validateOrder(body) {
  if (!isPlainObject(body)) return { error: "An order payload is required." };
  const listingId = asString(body.listingId);
  if (!listingId) return { error: "A listingId is required." };
  const shippingAddress = asString(body.shippingAddress);
  if (shippingAddress.length < 10) {
    return { error: "A full shipping address (at least 10 characters) is required." };
  }
  const note = asString(body.note).slice(0, 500);
  return { value: { listingId, shippingAddress, note } };
}

export function validateReview(body) {
  if (!isPlainObject(body)) return { error: "A review payload is required." };
  const orderId = asString(body.orderId);
  if (!orderId) return { error: "An orderId is required." };
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { error: "Rating must be a whole number between 1 and 5." };
  }
  const comment = asString(body.comment);
  if (comment.length < 5 || comment.length > 800) {
    return { error: "Comment must be between 5 and 800 characters." };
  }
  return { value: { orderId, rating, comment } };
}

export function validateSellerApplication(body) {
  if (!isPlainObject(body)) return { error: "A seller application payload is required." };
  const businessName = asString(body.businessName);
  if (businessName.length < 3 || businessName.length > 80) {
    return { error: "Business name must be between 3 and 80 characters." };
  }
  const businessDescription = asString(body.businessDescription);
  if (businessDescription.length < 20) {
    return { error: "Describe your business in at least 20 characters." };
  }
  const nidOrDocument = asString(body.nidOrDocument);
  // Uploaded files are hosted on ImgBB (absolute https URL); seeded samples
  // live in the client's public folder under /images/.
  if (!/^(https?:\/\/|\/images\/)/.test(nidOrDocument)) {
    return { error: "Upload an ID document and provide its image URL." };
  }
  return { value: { businessName, businessDescription, nidOrDocument } };
}

export function validateCategory(body) {
  if (!isPlainObject(body)) return { error: "A category payload is required." };
  const name = asString(body.name);
  if (name.length < 2 || name.length > 40) {
    return { error: "Category name must be between 2 and 40 characters." };
  }
  const description = asString(body.description).slice(0, 300);
  const image = asString(body.image);
  const isActive = body.isActive === undefined ? true : Boolean(body.isActive);
  return { value: { name, description, image, isActive } };
}

export function validateProfile(body, { isSeller = false } = {}) {
  if (!isPlainObject(body)) return { error: "A profile payload is required." };
  const out = {};
  const name = asString(body.name);
  if (name && (name.length < 2 || name.length > 80)) {
    return { error: "Name must be between 2 and 80 characters." };
  }
  if (name) out.name = name;
  if (body.profileImage !== undefined) out.profileImage = asString(body.profileImage);
  if (body.phone !== undefined) out.phone = asString(body.phone).slice(0, 24);
  if (body.address !== undefined) out.address = asString(body.address).slice(0, 200);
  if (isSeller) {
    if (body.businessName !== undefined) out.businessName = asString(body.businessName).slice(0, 80);
    if (body.businessDescription !== undefined) {
      out.businessDescription = asString(body.businessDescription).slice(0, 600);
    }
  }
  return { value: out };
}

/** Normalise a pagination query string pair. */
export function readPagination(query, { defaultSize = 12, maxSize = 100 } = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(maxSize, Math.max(1, Number.parseInt(query.pageSize, 10) || defaultSize));
  return { page, pageSize, skip: (page - 1) * pageSize };
}

/** The single pagination envelope (CONTRACT §6.2). */
export function paginate(data, { page, pageSize, totalItems }) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  return {
    data,
    pagination: {
      page,
      pageSize,
      totalItems,
      totalPages,
      hasNext: page < totalPages,
    },
  };
}
