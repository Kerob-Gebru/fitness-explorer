// HTTP handlers for workout overview, active workout draft settings, and workout plan CRUD.
import { User } from "../models/User.js";
import {
  createWorkoutStore,
  normalizeDraftPayload,
  normalizePlanPayload,
  sanitizeWorkoutState,
} from "../models/Workout.js";

export { sanitizeWorkoutState };

const defaultWorkoutStore = createWorkoutStore({ UserModel: User });
let activeWorkoutStore = defaultWorkoutStore;

export const setWorkoutStore = (store) => {
  activeWorkoutStore = store || defaultWorkoutStore;
};

export const getWorkouts = async (req, res) => {
  try {
    const workout = await activeWorkoutStore.getWorkoutOverview(req.auth.userId);
    return res.status(200).json({
      success: true,
      data: workout,
    });
  } catch (error) {
    console.error("Get workouts error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to load workouts.",
    });
  }
};

export const updateWorkoutDraft = async (req, res) => {
  try {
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

    return res.status(200).json({
      success: true,
      message: "Workout draft updated.",
      data: result,
    });
  } catch (error) {
    console.error("Update workout draft error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to update workout draft.",
    });
  }
};

export const createWorkoutPlan = async (req, res) => {
  try {
    const fields = normalizePlanPayload(req.body);
    if (!fields) {
      return res.status(400).json({
        success: false,
        message: "Workout plan name is required.",
      });
    }

    const result = await activeWorkoutStore.createPlan(req.auth.userId, fields);
    return res.status(201).json({
      success: true,
      message: "Workout plan created.",
      data: result,
    });
  } catch (error) {
    console.error("Create workout plan error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to create workout plan.",
    });
  }
};

export const updateWorkoutPlan = async (req, res) => {
  try {
    const planId = typeof req.params.id === "string" ? req.params.id.trim() : "";
    if (!planId) {
      return res.status(400).json({
        success: false,
        message: "Invalid workout plan ID.",
      });
    }

    const fields = normalizePlanPayload(req.body);
    if (!fields) {
      return res.status(400).json({
        success: false,
        message: "Workout plan name is required.",
      });
    }

    const result = await activeWorkoutStore.updatePlan(req.auth.userId, planId, fields);
    if (!result) {
      return res.status(404).json({
        success: false,
        message: "Workout plan not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Workout plan updated.",
      data: result,
    });
  } catch (error) {
    console.error("Update workout plan error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to update workout plan.",
    });
  }
};

export const deleteWorkoutPlan = async (req, res) => {
  try {
    const planId = typeof req.params.id === "string" ? req.params.id.trim() : "";
    if (!planId) {
      return res.status(400).json({
        success: false,
        message: "Invalid workout plan ID.",
      });
    }

    const { deleted, plans } = await activeWorkoutStore.deletePlan(req.auth.userId, planId);
    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: "Workout plan not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Workout plan deleted.",
      data: { deletedPlanId: planId, plans },
    });
  } catch (error) {
    console.error("Delete workout plan error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to delete workout plan.",
    });
  }
};
