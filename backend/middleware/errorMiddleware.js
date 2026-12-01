/**
 * errorMiddleware.js
 *
 * Central Express error handling. Provides a 404 JSON handler for unknown /api
 * routes and top-level error middleware handlers that map Multer upload errors,
 * file-type rejections, and CORS failures to clean JSON responses, logging
 * unexpected API errors via utils/logger.js.
 */
import multer from "multer";
import { logError } from "../utils/logger.js";

export const notFoundApiHandler = (req, res) => {
  return res.status(404).json({
    success: false,
    message: `API route not found: ${req.method} ${req.originalUrl}`,
  });
};

const handleExpressError = (error, req, res, next, apiOnly) => {
  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        success: false,
        message: "Image is too large. Maximum allowed size is 5 MB.",
      });
    }
    if (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE") {
      return res.status(400).json({
        success: false,
        message: "Upload one image file at a time using the 'image' field.",
      });
    }
    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }

  if (error.message === "Only JPG, JPEG, PNG, GIF, and WEBP images are allowed.") {
    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }

  if (error.message === "Origin not allowed by CORS.") {
    return res.status(403).json({
      success: false,
      message: error.message,
    });
  }

  if (apiOnly || req.path.startsWith("/api/")) {
    logError("API error:", error?.stack || error?.message || String(error));
    return res.status(500).json({
      success: false,
      message: "An unexpected server error occurred.",
    });
  }

  return next(error);
};

export const errorHandler = (error, req, res, next) =>
  handleExpressError(error, req, res, next, false);

export const apiErrorHandler = (error, req, res, next) =>
  handleExpressError(error, req, res, next, true);
