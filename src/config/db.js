import { MongoClient, ObjectId } from "mongodb";

/**
 * Single pooled MongoDB connection for the modular server (CONTRACT §2).
 *
 * `connectDB()` opens (or reuses) the shared connection; `connectionPromise`
 * caches an in-flight connect so concurrent requests never open parallel
 * clients. `getDB()` returns the connected database and `col(name)` is the
 * collection helper used by module models.
 */

const clientOptions = { appName: "Bechedaw" };

let client;
let database;
let connectionPromise;

export const DB_NAME = process.env.DB_NAME || "bechedaw";

export async function connectDB() {
  if (database) return database;

  if (!process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI is not configured");
  }

  if (!connectionPromise) {
    client = new MongoClient(process.env.MONGODB_URI, clientOptions);

    connectionPromise = client
      .connect()
      .then(async (connectedClient) => {
        const db = connectedClient.db(process.env.DB_NAME || "bechedaw");
        // Assignment 10 Data Design names the account collection `users`.
        // Older local databases used BetterAuth's default `user` name — migrate once.
        try {
          const legacy = await db.listCollections({ name: "user" }, { nameOnly: true }).toArray();
          const target = await db.listCollections({ name: "users" }, { nameOnly: true }).toArray();
          if (legacy.length && !target.length) {
            await db.renameCollection("user", "users");
            console.log("[bechedaw] Renamed legacy account collection `user` -> `users`");
          }
        } catch (renameError) {
          console.warn("[bechedaw] account collection rename skipped:", renameError?.message ?? renameError);
        }
        database = db;
        console.log(`[bechedaw] Successfully connected to MongoDB (db: ${database.databaseName})`);
        return database;
      })
      .catch((error) => {
        client = undefined;
        database = undefined;
        connectionPromise = undefined;
        throw error;
      });
  }

  return connectionPromise;
}

export function getDB() {
  if (!database) {
    throw new Error("Database is not connected. Call connectDB() first.");
  }
  return database;
}

export function getClient() {
  return client;
}

export async function disconnectDB() {
  if (client) await client.close();
  client = undefined;
  database = undefined;
  connectionPromise = undefined;
}

/** Return a collection handle. Throws if connectDB() has not run yet. */
export function col(name) {
  return getDB().collection(name);
}

/** Parse a string into an ObjectId, or null when invalid. */
export function toObjectId(value) {
  try {
    return new ObjectId(String(value));
  } catch {
    return null;
  }
}

/** Safe index creation — a single index failure never blocks serving requests. */
export async function ensureIndexes() {
  const specs = [
    ["users", { email: 1 }, { unique: true }],
    ["categories", { slug: 1 }, { unique: true }],
    ["categories", { name: 1 }, { unique: true }],
    ["listings", { sellerId: 1 }, {}],
    ["listings", { categorySlug: 1, status: 1, createdAt: -1 }, {}],
    ["listings", { status: 1, createdAt: -1 }, {}],
    ["listings", { price: 1 }, {}],
    ["listings", { title: "text", description: "text", tags: "text" }, {}],
    ["orders", { buyerId: 1, createdAt: -1 }, {}],
    ["orders", { sellerId: 1, createdAt: -1 }, {}],
    ["orders", { status: 1 }, {}],
    // Partial ($type string) rather than sparse: sparse indexes still index
    // explicit `null` values and collide with E11000 on the second null.
    [
      "orders",
      { idempotencyKey: 1 },
      { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } },
    ],
    ["payments", { orderId: 1 }, { unique: true }],
    [
      "payments",
      { sessionId: 1 },
      { unique: true, partialFilterExpression: { sessionId: { $type: "string" } } },
    ],
    [
      "payments",
      { transactionId: 1 },
      { unique: true, partialFilterExpression: { transactionId: { $type: "string" } } },
    ],
    ["reviews", { listingId: 1, createdAt: -1 }, {}],
    ["reviews", { orderId: 1 }, { unique: true }],
    ["sellerApplications", { userId: 1 }, { unique: true }],
    ["sellerApplications", { status: 1, createdAt: -1 }, {}],
    ["notifications", { userId: 1, createdAt: -1 }, {}],
    ["notifications", { userId: 1, readAt: 1 }, {}],
    ["messages", { orderId: 1, createdAt: -1 }, {}],
    ["messages", { recipientId: 1, isRead: 1 }, {}],
    ["reports", { status: 1, createdAt: -1 }, {}],
    ["reports", { listingId: 1 }, {}],
  ];

  for (const [name, keys, options] of specs) {
    try {
      await col(name).createIndex(keys, options);
    } catch (error) {
      // IndexOptionsConflict (85) / IndexKeySpecsConflict (86): an older index on
      // the same keys exists with different options (e.g. sparse instead of
      // partial). Drop and recreate once so upgrades converge automatically.
      if (error?.code === 85 || error?.code === 86) {
        try {
          const existing = await col(name).indexes();
          const match = existing.find(
            (idx) => JSON.stringify(idx.key) === JSON.stringify(keys) && idx.name !== "_id_"
          );
          if (match) {
            await col(name).dropIndex(match.name);
            await col(name).createIndex(keys, options);
            console.log(`[bechedaw] index recreated on ${name}:`, JSON.stringify(keys));
            continue;
          }
        } catch (recreateError) {
          console.warn(`[bechedaw] index recreate failed on ${name}:`, recreateError?.message ?? recreateError);
          continue;
        }
      }
      console.warn(`[bechedaw] index skipped on ${name}:`, error?.message ?? error);
    }
  }
}
