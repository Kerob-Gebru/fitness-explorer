// HTTP handlers for workout overview, active workout draft settings, and workout plan CRUD.
import { User } from "../models/User.js";
import {
  createWorkoutStore,
  normalizeDraftPayload,
  normalizePlanPayload,
  sanitizeWorkoutState,
} from "../models/Workout.js";
import { asyncHandler, fail } from "../utils/authHelpers.js";

export { sanitizeWorkoutState };

const defaultWorkoutStore = createWorkoutStore({ UserModel: User });
let activeWorkoutStore = defaultWorkoutStore;

export const setWorkoutStore = (store) => {
  activeWorkoutStore = store || defaultWorkoutStore;
};

export const getWorkouts = asyncHandler("Failed to load workouts.", async (req, res) => {
  const workout = await activeWorkoutStore.getWorkoutOverview(req.auth.userId);
  return res.status(200).json({ success: true, data: workout });
});

export const updateWorkoutDraft = asyncHandler("Failed to update workout draft.", async (req, res) => {
  const { name, goalMinutes } = normalizeDraftPayload(req.body);
  const result = await activeWorkoutStore.updateDraft(req.auth.userId, {
    name,
    goalMinutes,
    exercises: Array.isArray(req.body?.exercises) ? req.body.exercises.slice(0, 200) : undefined,
    configs:
      req.body?.configs && typeof req.body.configs === "object" && !Array.isArray(req.body.configs)
        ? req.body.configs
        : undefined,
    completed: Array.isArray(req.body?.completed) ? req.body.completed : undefined,
  });

  return res.status(200).json({ success: true, message: "Workout draft updated.", data: result });
});

export const createWorkoutPlan = asyncHandler("Failed to create workout plan.", async (req, res) => {
  const fields = normalizePlanPayload(req.body);
  if (!fields) return fail(res, 400, "Workout plan name is required.");

  const result = await activeWorkoutStore.createPlan(req.auth.userId, fields);
  return res.status(201).json({ success: true, message: "Workout plan created.", data: result });
});

export const updateWorkoutPlan = asyncHandler("Failed to update workout plan.", async (req, res) => {
  const planId = typeof req.params.id === "string" ? req.params.id.trim() : "";
  if (!planId) return fail(res, 400, "Invalid workout plan ID.");

  const fields = normalizePlanPayload(req.body);
  if (!fields) return fail(res, 400, "Workout plan name is required.");

  const result = await activeWorkoutStore.updatePlan(req.auth.userId, planId, fields);
  if (!result) return fail(res, 404, "Workout plan not found.");

  return res.status(200).json({ success: true, message: "Workout plan updated.", data: result });
});

export const deleteWorkoutPlan = asyncHandler("Failed to delete workout plan.", async (req, res) => {
  const planId = typeof req.params.id === "string" ? req.params.id.trim() : "";
  if (!planId) return fail(res, 400, "Invalid workout plan ID.");

  const { deleted, plans } = await activeWorkoutStore.deletePlan(req.auth.userId, planId);
  if (!deleted) return fail(res, 404, "Workout plan not found.");

  return res.status(200).json({
    success: true,
    message: "Workout plan deleted.",
    data: { deletedPlanId: planId, plans },
  });
});
