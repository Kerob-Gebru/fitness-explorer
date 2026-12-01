/**
 * index.js (routes)
 *
 * Aggregates all API routers under /api: /auth, /exercises, /favorites,
 * /workouts, and /user-state, plus a /api/health liveness endpoint.
 */
import express from "express";
import { getUserState, requireAuth, saveUserState } from "../controllers/authController.js";
import { authRoutes } from "./authRoutes.js";
import { exerciseRoutes } from "./exerciseRoutes.js";
import { favoriteRoutes } from "./favoriteRoutes.js";
import { workoutRoutes } from "./workoutRoutes.js";

export const apiRouter = express.Router();

apiRouter.use("/auth", authRoutes);
apiRouter.use("/exercises", exerciseRoutes);
apiRouter.use("/favorites", favoriteRoutes);
apiRouter.use("/workouts", workoutRoutes);

apiRouter.get("/user-state", requireAuth, getUserState);
apiRouter.put("/user-state", requireAuth, saveUserState);

apiRouter.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Fitness Explorer API is running!",
    timestamp: new Date().toISOString(),
  });
});

