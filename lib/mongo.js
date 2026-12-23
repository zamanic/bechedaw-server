import { MongoClient, ObjectId } from "mongodb";

/**
 * Single pooled MongoClient for the whole server (CONTRACT §2).
 *
 * The connection string is `MONGODB_URI`; `DB_NAME` defaults to `bechedaw`.
 * `ensureIndexes()` is exported so both `index.js` (boot) and `seed.js` create
 * the exact same index set.
 */

const uri = process.env.MONGODB_URI;

if (!uri) {
  throw new Error(
    "MONGODB_URI is not set. Copy .env.example to .env and fill in the connection string."
  );
}

const client = new MongoClient(uri, { appName: "Bechedaw" });

export const DB_NAME = process.env.DB_NAME || "bechedaw";

let db = null;

export async function connectToMongoDB() {
  await client.connect();
  db = client.db(DB_NAME);
  console.log(`[bechedaw] connected to MongoDB (db: ${DB_NAME})`);
  return client;
}

export async function disconnectFromMongoDB() {
  await client.close();
}

/** Return a collection handle. Throws if connectToMongoDB() has not run yet. */
export function col(name) {
  if (!db) throw new Error("Database not connected. Call connectToMongoDB() first.");
  return db.collection(name);
}

/** Parse a route param into an ObjectId, or null when it is not a valid one. */
export function toObjectId(value) {
  try {
    return new ObjectId(String(value));
  } catch {
    return null;
  }
}

/**
 * Create every index the contract names (CONTRACT §2.2). Safe to call twice.
 * A failure warns rather than killing the server.
 */
export async function ensureIndexes() {
  await Promise.all([
    col("user").createIndex({ email: 1 }, { unique: true }),
    col("categories").createIndex({ slug: 1 }, { unique: true }),
    col("categories").createIndex({ name: 1 }, { unique: true }),
    col("listings").createIndex({ sellerId: 1 }),
    col("listings").createIndex({ categorySlug: 1, status: 1, createdAt: -1 }),
    col("listings").createIndex({ status: 1, createdAt: -1 }),
    col("listings").createIndex({ price: 1 }),
    col("listings").createIndex({ title: "text", description: "text", tags: "text" }),
    col("orders").createIndex({ buyerId: 1, createdAt: -1 }),
    col("orders").createIndex({ sellerId: 1, createdAt: -1 }),
    col("orders").createIndex({ status: 1 }),
    col("orders").createIndex({ idempotencyKey: 1 }, { unique: true, sparse: true }),
    col("payments").createIndex({ orderId: 1 }, { unique: true }),
    col("payments").createIndex({ transactionId: 1 }, { unique: true, sparse: true }),
    col("reviews").createIndex({ listingId: 1, createdAt: -1 }),
    col("reviews").createIndex({ orderId: 1 }, { unique: true }),
    col("sellerApplications").createIndex({ userId: 1 }, { unique: true }),
    col("sellerApplications").createIndex({ status: 1, createdAt: -1 }),
    col("notifications").createIndex({ userId: 1, createdAt: -1 }),
    col("notifications").createIndex({ userId: 1, readAt: 1 }),
    col("messages").createIndex({ orderId: 1, createdAt: -1 }),
    col("messages").createIndex({ recipientId: 1, isRead: 1 }),
  ]);
  console.log("[bechedaw] MongoDB indexes ensured.");
}

export { client };
