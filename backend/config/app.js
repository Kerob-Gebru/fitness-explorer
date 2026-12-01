// Centralized Express application settings (ports, CORS origins, upload limits).
import http from "node:http";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { uploadDirectory } from "../utils/fileHelpers.js";
import { logInfo } from "../utils/logger.js";

const configuredOrigins = (process.env.CLIENT_ORIGIN || "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);

const defaultAllowedOrigins = new Set([
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://[::1]:3000",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://[::1]:5173",
  "http://localhost:4173",
  ...configuredOrigins,
]);

export const isAllowedOrigin = (origin) => {
  if (!origin || defaultAllowedOrigins.has(origin)) return true;
  try {
    const url = new URL(origin);
    const isHttp = url.protocol === "http:" || url.protocol === "https:";
    if (!isHttp) return false;
    if (
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "[::1]" ||
      url.hostname === "::1"
    ) {
      return true;
    }
    if (
      url.hostname.endsWith(".run.app") ||
      url.hostname.endsWith(".googleusercontent.com")
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
};

export const appConfig = Object.freeze({
  backendPort: Number(process.env.BACKEND_PORT) || 5000,
  fullstackPort: Number(process.env.PORT) || 3001,
  jsonBodyLimit: "1mb",
  maxUploadSizeBytes: 5 * 1024 * 1024,
  corsOptions: {
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Origin not allowed by CORS."));
    },
    credentials: true,
    allowedHeaders: ["Content-Type", "Authorization"],
  },
});

export const createBaseExpressApp = ({ contentSecurityPolicy } = {}) => {
  const app = express();
  const helmetOptions = {
    crossOriginResourcePolicy: { policy: "cross-origin" },
  };
  if (contentSecurityPolicy !== undefined) {
    helmetOptions.contentSecurityPolicy = contentSecurityPolicy;
  }

  app.use(helmet(helmetOptions));
  app.use(cors(appConfig.corsOptions));
  app.use(express.json({ limit: appConfig.jsonBodyLimit }));
  app.use("/uploads", express.static(uploadDirectory));
  return app;
};

export const startHttpServer = (app, port, label = "Fitness Explorer API") => {
  const server = http.createServer(app);
  const explicitHost = process.env.HOST?.trim();

  return new Promise((resolve, reject) => {
    let fellBackToIpv4 = false;

    const handleListening = () => {
      server.removeListener("error", handleError);
      logInfo(`${label} running on http://localhost:${port}`);
      resolve(server);
    };

    const handleError = (error) => {
      if (
        !explicitHost &&
        !fellBackToIpv4 &&
        (error?.code === "EAFNOSUPPORT" || error?.code === "EADDRNOTAVAIL")
      ) {
        fellBackToIpv4 = true;
        server.listen(port, "0.0.0.0", handleListening);
        return;
      }
      reject(error);
    };

    server.on("error", handleError);
    if (explicitHost) {
      server.listen(port, explicitHost, handleListening);
    } else {
      server.listen({ port, host: "::", ipv6Only: false }, handleListening);
    }
  });
};
