import app from "../src/app.js";

/**
 * Vercel serverless entry point.
 *
 * Vercel only turns files under `api/` into functions, so this thin adapter
 * re-exports the same Express app that `server.js` starts locally. All routes
 * still live in `src/app.js` + `src/module/*`; `server.js` remains the root
 * entry for local development (`node server.js`).
 */
export default app;
