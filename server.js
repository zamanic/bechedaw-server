import "dotenv/config";
import app from "./src/app.js";
import { connectDB, ensureIndexes } from "./src/config/db.js";

const PORT = process.env.PORT || 8000;

// Local development: connect to MongoDB before starting the HTTP server.
// On Vercel/serverless (or NODE_ENV=production hosting), the platform uses the
// exported Express app and databaseMiddleware ensures a connection per invocation.
if (process.env.NODE_ENV !== "production" && !process.env.VERCEL) {
  connectDB()
    .then(async () => {
      await ensureIndexes();
      app.listen(PORT, () => {
        console.log(`Server is running on port ${PORT}`);
      });
    })
    .catch((error) => {
      console.error("Failed to start server:", error);
      process.exit(1);
    });
}

export default app;
