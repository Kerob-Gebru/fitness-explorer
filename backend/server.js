/**
 * server.js (backend entry point)
 *
 * Boots the Fitness Explorer API: loads env config, applies Helmet/CORS/JSON
 * middleware, serves /uploads statically, mounts the /api router with a 404
 * fallback and centralized error handler, pings the database at startup
 * (degrading to disk-manifest mode if unavailable), and listens on the
 * configured port with IPv6/IPv4 fallback.
 */
import "./config/loadEnv.js";
import { appConfig, createBaseExpressApp, startHttpServer } from "./config/app.js";
import { testDatabaseConnection } from "./config/db.js";
import { createErrorHandler, notFoundApiHandler } from "./middleware/errorMiddleware.js";
import apiRouter from "./routes/index.js";
import { logger } from "./utils/logger.js";

const app = createBaseExpressApp();

app.use("/api", apiRouter);
app.use("/api", notFoundApiHandler);
app.use(createErrorHandler({ apiOnly: true }));

async function startServer() {
  try {
    await testDatabaseConnection();
  } catch {
    logger.warn(
      "Database unavailable at startup — running in disk-manifest upload mode for non-DB exercises."
    );
  }

  await startHttpServer(app, appConfig.backendPort, "Fitness Explorer API");
}

startServer();
