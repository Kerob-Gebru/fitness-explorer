/**
 * workoutRoutes.js
 *
 * Workout API routes mounted at /api/workouts: overview, draft settings, and
 * workout plan CRUD. All routes require a valid bearer access token (requireAuth).
 */
import express from "express";
import { requireAuth } from "../controllers/authController.js";
import {
  createWorkoutPlan,
  deleteWorkoutPlan,
  getWorkouts,
  updateWorkoutDraft,
  updateWorkoutPlan,
} from "../controllers/workoutController.js";

export const workoutRoutes = express.Router();

workoutRoutes.get("/", requireAuth, getWorkouts);
workoutRoutes.put("/draft", requireAuth, updateWorkoutDraft);
workoutRoutes.post("/plans", requireAuth, createWorkoutPlan);
workoutRoutes.put("/plans/:id", requireAuth, updateWorkoutPlan);
workoutRoutes.delete("/plans/:id", requireAuth, deleteWorkoutPlan);
