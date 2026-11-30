/**
 * userStateService.js
 *
 * Express handlers for the user-state sync API (GET/PUT /api/user-state).
 * Defines createUserStateHandlers(store), which sanitizes the client payload
 * (favorites, recent exercises, workout state, profile) with size limits and
 * returns getState/saveState handlers that persist the merged snapshot via the
 * injected store.
 */
import { sanitizeUser } from "../utils/authHelpers.js";
import {
  USER_PROFILE_TABLE_METADATA,
  sanitizeProfilePayload,
} from "../models/userProfileSchema.js";

function asPlainObject(value, fallback = {}) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
}

export function extractValidGoalUpdates(goals) {
  if (!goals || typeof goals !== "object" || Array.isArray(goals)) return {};
  const updates = {};
  if (Number.isInteger(goals.weekly) && goals.weekly >= 1 && goals.weekly <= 14) {
    updates.weekly_workout_goal = goals.weekly;
  }
  if (Number.isInteger(goals.monthly) && goals.monthly >= 1 && goals.monthly <= 60) {
    updates.monthly_workout_goal = goals.monthly;
  }
  return updates;
}

function sanitizeUserStatePayload(raw) {
  const input = asPlainObject(raw);
  const rawWorkout = asPlainObject(input.workout);

  return {
    favorites: Array.isArray(input.favorites) ? input.favorites.slice(0, 500) : [],
    recentExercises: Array.isArray(input.recentExercises) ? input.recentExercises.slice(0, 12) : [],
    profile: sanitizeProfilePayload(input.profile),
    workout: {
      exercises: Array.isArray(rawWorkout.exercises) ? rawWorkout.exercises.slice(0, 200) : [],
      goals: asPlainObject(rawWorkout.goals, { weekly: 3, monthly: 12 }),
      settings: asPlainObject(rawWorkout.settings, {
        name: "My training session",
        goalMinutes: 45,
        configs: {},
        completed: [],
      }),
      plans: Array.isArray(rawWorkout.plans) ? rawWorkout.plans.slice(0, 200) : [],
      history: Array.isArray(rawWorkout.history) ? rawWorkout.history.slice(0, 500) : [],
      scheduledWorkouts: Array.isArray(rawWorkout.scheduledWorkouts)
        ? rawWorkout.scheduledWorkouts.slice(0, 500)
        : [],
      activeSession: asPlainObject(rawWorkout.activeSession, null),
    },
  };
}

export function createUserStateHandlers(store) {
  async function getState(req, res) {
    try {
      const record = await store.getUserState(req.auth.userId);
      return res.status(200).json({
        success: true,
        data: {
          state: record ? sanitizeUserStatePayload(record) : null,
          updatedAt: record?.updatedAt || null,
          user: sanitizeUser(req.auth.user),
          profileSchema: USER_PROFILE_TABLE_METADATA,
        },
      });
    } catch (error) {
      console.error("Load user state failed:", error.message);
      return res.status(500).json({
        success: false,
        message: "Failed to load saved user data.",
      });
    }
  }

  async function saveState(req, res) {
    try {
      const payload = sanitizeUserStatePayload(req.body);
      const { record, user } = await store.saveUserState(req.auth.userId, payload);
      return res.status(200).json({
        success: true,
        data: {
          state: sanitizeUserStatePayload(record),
          updatedAt: record.updatedAt,
          user: sanitizeUser(user || req.auth.user),
          profileSchema: USER_PROFILE_TABLE_METADATA,
        },
      });
    } catch (error) {
      console.error("Save user state failed:", error.message);
      return res.status(500).json({
        success: false,
        message: "Failed to save user data.",
      });
    }
  }

  return {
    getState,
    saveState,
  };
}
