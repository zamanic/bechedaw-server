/**
 * Backwards-compatible bridge to the single pooled MongoClient in
 * `src/config/db.js`. Shared helpers (`lib/notify.js`, `lib/sslcommerz.js`,
 * `lib/paymentProvider.js`) import from here so they share the exact same
 * connection as the modular `src/module/*` models.
 */
export {
  DB_NAME,
  connectDB as connectToMongoDB,
  disconnectDB as disconnectFromMongoDB,
  getClient,
  getDB,
  col,
  toObjectId,
  ensureIndexes,
} from "../src/config/db.js";
