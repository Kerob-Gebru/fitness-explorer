/**
 * workoutController.js
 *
 * Dedicated HTTP handlers and payload normalization for the Workout domain
 * (WorkoutPlan and WorkoutDraft models + fileAuthStore fallback). Exports
 * sanitizeWorkoutState for authController, plus getWorkouts,
 * updateWorkoutDraft, createWorkoutPlan, updateWorkoutPlan, and
 * deleteWorkoutPlan.
 */
import crypto from "node:crypto";
import { WorkoutDraft, WorkoutPlan } from "../models/Workout.js";
import { getUserState, saveUserState } from "../services/fileAuthStore.js";

const asPlainObject = (value, fallback = {}) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : fallback;

export const sanitizeWorkoutState = (rawWorkout) => {
  const workout = asPlainObject(rawWorkout);
  return {
    exercises: Array.isArray(workout.exercises) ? workout.exercises.slice(0, 200) : [],
    goals: asPlainObject(workout.goals, { weekly: 3, monthly: 12 }),
    settings: asPlainObject(workout.settings, {
      name: "My training session",
      goalMinutes: 45,
      configs: {},
      completed: [],
    }),
    plans: Array.isArray(workout.plans) ? workout.plans.slice(0, 200) : [],
    history: Array.isArray(workout.history) ? workout.history.slice(0, 500) : [],
    scheduledWorkouts: Array.isArray(workout.scheduledWorkouts)
      ? workout.scheduledWorkouts.slice(0, 500)
      : [],
    activeSession: asPlainObject(workout.activeSession, null),
  };
};

const normalizePlanPayload = (body = {}) => {
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return null;
  const description =
    typeof body?.description === "string" ? body.description.trim().slice(0, 300) : "";
  const exercises = Array.isArray(body?.exercises) ? body.exercises.slice(0, 200) : [];
  return { name, description, exercises };
};

const defaultWorkoutStore = {
  getWorkoutOverview: async (userId) => {
    const fileState = await getUserState(userId);
    const workout = sanitizeWorkoutState(fileState?.workout);

    if (WorkoutPlan && WorkoutDraft) {
      try {
        const [dbPlans, dbDraft] = await Promise.all([
          WorkoutPlan.findAll({
            where: { user_id: userId },
            order: [["updated_at", "DESC"]],
          }),
          WorkoutDraft.findByPk(userId),
        ]);

        if (dbPlans.length > 0) {
          const filePlanById = new Map(workout.plans.map((plan) => [String(plan.id), plan]));
          workout.plans = dbPlans.map((row) => {
            const existing = filePlanById.get(String(row.id)) || {};
            return {
              ...existing,
              id: row.id,
              name: row.name,
              description: row.description,
              createdAt: row.created_at,
              updatedAt: row.updated_at,
            };
          });
        }

        if (dbDraft) {
          workout.settings = {
            ...workout.settings,
            name: dbDraft.name,
            goalMinutes: Number(dbDraft.goal_minutes),
          };
        }
      } catch {
        // Fallback silently to fileAuthStore when SQL DB is unavailable.
      }
    }

    return workout;
  },

  updateDraft: async (userId, draftFields) => {
    if (WorkoutDraft) {
      try {
        await WorkoutDraft.upsert({
          user_id: userId,
          name: draftFields.name,
          goal_minutes: draftFields.goalMinutes,
        });
      } catch {
        // Fallback silently to fileAuthStore when SQL DB is unavailable.
      }
    }

    const prevState = (await getUserState(userId)) || {
      favorites: [],
      recentExercises: [],
      workout: {},
    };
    const prevWorkout = sanitizeWorkoutState(prevState.workout);
    const nextWorkout = {
      ...prevWorkout,
      ...(draftFields.exercises !== undefined ? { exercises: draftFields.exercises } : {}),
      settings: {
        ...prevWorkout.settings,
        name: draftFields.name,
        goalMinutes: draftFields.goalMinutes,
        ...(draftFields.configs !== undefined ? { configs: draftFields.configs } : {}),
        ...(draftFields.completed !== undefined ? { completed: draftFields.completed } : {}),
      },
    };
    await saveUserState(userId, { ...prevState, workout: nextWorkout });
    return { draft: nextWorkout.settings, workout: nextWorkout };
  },

  createPlan: async (userId, fields) => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const plan = {
      id,
      name: fields.name,
      description: fields.description,
      exercises: fields.exercises,
      createdAt: now,
      updatedAt: now,
    };

    if (WorkoutPlan) {
      try {
        await WorkoutPlan.create({
          id,
          user_id: userId,
          name: fields.name,
          description: fields.description,
        });
      } catch {
        // Fallback silently to fileAuthStore when SQL DB is unavailable.
      }
    }

    const prevState = (await getUserState(userId)) || {
      favorites: [],
      recentExercises: [],
      workout: {},
    };
    const prevWorkout = sanitizeWorkoutState(prevState.workout);
    const plans = [plan, ...prevWorkout.plans].slice(0, 200);
    await saveUserState(userId, {
      ...prevState,
      workout: { ...prevWorkout, plans },
    });
    return { plan, plans };
  },

  updatePlan: async (userId, planId, fields) => {
    let updatedInSql = false;
    if (WorkoutPlan) {
      try {
        const [affected] = await WorkoutPlan.update(
          { name: fields.name, description: fields.description },
          { where: { id: planId, user_id: userId } }
        );
        updatedInSql = affected > 0;
      } catch {
        // Fallback silently to fileAuthStore when SQL DB is unavailable.
      }
    }

    const prevState = await getUserState(userId);
    const prevWorkout = sanitizeWorkoutState(prevState?.workout);
    const index = prevWorkout.plans.findIndex((item) => String(item?.id) === String(planId));

    if (index < 0 && !updatedInSql) {
      return null;
    }

    const now = new Date().toISOString();
    const updatedPlan = {
      ...(index >= 0 ? prevWorkout.plans[index] : {}),
      id: planId,
      name: fields.name,
      description: fields.description,
      exercises: fields.exercises,
      updatedAt: now,
    };

    const nextPlans = [...prevWorkout.plans];
    if (index >= 0) {
      nextPlans[index] = updatedPlan;
    } else {
      nextPlans.unshift(updatedPlan);
    }

    if (prevState || updatedInSql) {
      const baseState = prevState || { favorites: [], recentExercises: [], workout: {} };
      await saveUserState(userId, {
        ...baseState,
        workout: { ...prevWorkout, plans: nextPlans },
      });
    }

    return { plan: updatedPlan, plans: nextPlans };
  },

  deletePlan: async (userId, planId) => {
    let deletedInSql = false;
    if (WorkoutPlan) {
      try {
        const affected = await WorkoutPlan.destroy({
          where: { id: planId, user_id: userId },
        });
        deletedInSql = affected > 0;
      } catch {
        // Fallback silently to fileAuthStore when SQL DB is unavailable.
      }
    }

    const prevState = await getUserState(userId);
    const prevWorkout = sanitizeWorkoutState(prevState?.workout);
    const nextPlans = prevWorkout.plans.filter((item) => String(item?.id) !== String(planId));
    const deletedInFile = nextPlans.length !== prevWorkout.plans.length;

    if (prevState && deletedInFile) {
      await saveUserState(userId, {
        ...prevState,
        workout: { ...prevWorkout, plans: nextPlans },
      });
    }

    return {
      deleted: deletedInSql || deletedInFile,
      plans: nextPlans,
    };
  },
};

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
    const rawName = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 60) : "";
    const name = rawName || "My training session";
    const parsedMinutes = Number(req.body?.goalMinutes);
    const goalMinutes =
      Number.isInteger(parsedMinutes) && parsedMinutes >= 1 && parsedMinutes <= 600
        ? parsedMinutes
        : 45;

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
