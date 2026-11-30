/**
 * userStateRoutes.js
 *
 * Routes for the authenticated user-state sync endpoint:
 *   GET /api/user-state - load the user's saved favorites, recents, workout state, and profile
 *   PUT /api/user-state - persist the user's full client-side state snapshot
 * Both routes require a valid bearer access token (requireAuth).
 */
import express from "express";
import { requireAuth } from "../controllers/authController.js";
import { getState, saveState } from "../controllers/userStateController.js";

const router = express.Router();

router.get("/", requireAuth, getState);
router.put("/", requireAuth, saveState);

export default router;
