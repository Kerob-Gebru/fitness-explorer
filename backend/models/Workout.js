// Sequelize models and query helpers for workout_plans and workout_drafts.
import crypto from "node:crypto";

const initWorkoutModels = async () => {
  try {
    const [{ DataTypes }, { default: sequelize }] = await Promise.all([
      import("sequelize"),
      import("../config/db.js"),
    ]);

    const WorkoutPlanModel = sequelize.define(
      "WorkoutPlan",
      {
        id: { type: DataTypes.CHAR(36), primaryKey: true, allowNull: false },
        user_id: {
          type: DataTypes.BIGINT.UNSIGNED,
          allowNull: false,
          references: { model: "users", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "CASCADE",
        },
        name: { type: DataTypes.STRING(60), allowNull: false },
        description: { type: DataTypes.STRING(300), allowNull: false, defaultValue: "" },
        created_at: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW },
        updated_at: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW },
      },
      {
        tableName: "workout_plans",
        timestamps: true,
        createdAt: "created_at",
        updatedAt: "updated_at",
        indexes: [
          { name: "workout_plans_user_updated", fields: ["user_id", "updated_at"] },
          { name: "workout_plans_user_id_unique", unique: true, fields: ["user_id", "id"] },
        ],
      }
    );

    const WorkoutDraftModel = sequelize.define(
      "WorkoutDraft",
      {
        user_id: {
          type: DataTypes.BIGINT.UNSIGNED,
          primaryKey: true,
          allowNull: false,
          references: { model: "users", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "CASCADE",
        },
        name: { type: DataTypes.STRING(60), allowNull: false, defaultValue: "My training session" },
        goal_minutes: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 45 },
        created_at: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW },
        updated_at: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW },
      },
      {
        tableName: "workout_drafts",
        timestamps: true,
        createdAt: "created_at",
        updatedAt: "updated_at",
      }
    );

    return { WorkoutPlan: WorkoutPlanModel, WorkoutDraft: WorkoutDraftModel };
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    return { WorkoutPlan: null, WorkoutDraft: null };
  }
};

const workoutModels = await initWorkoutModels();
export const WorkoutPlan = workoutModels.WorkoutPlan;
export const WorkoutDraft = workoutModels.WorkoutDraft;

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

export const normalizePlanPayload = (body = {}) => {
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return null;
  return {
    name,
    description: typeof body?.description === "string" ? body.description.trim().slice(0, 300) : "",
    exercises: Array.isArray(body?.exercises) ? body.exercises.slice(0, 200) : [],
  };
};

export const normalizeDraftPayload = (body = {}) => {
  const rawName = typeof body?.name === "string" ? body.name.trim().slice(0, 60) : "";
  const parsedMinutes = Number(body?.goalMinutes);
  return {
    name: rawName || "My training session",
    goalMinutes:
      Number.isInteger(parsedMinutes) && parsedMinutes >= 1 && parsedMinutes <= 600
        ? parsedMinutes
        : 45,
  };
};

const mapPlanRow = (row) => {
  const plain = typeof row?.get === "function" ? row.get({ plain: true }) : row;
  return {
    id: plain.id,
    name: plain.name,
    description: plain.description || "",
    exercises: [],
    createdAt: plain.created_at,
    updatedAt: plain.updated_at,
  };
};

export const createWorkoutStore = ({
  WorkoutPlanModel = WorkoutPlan,
  WorkoutDraftModel = WorkoutDraft,
  UserModel = null,
} = {}) => {
  const requireModels = () => {
    if (!WorkoutPlanModel || !WorkoutDraftModel) {
      throw new Error("Workout models are unavailable. Ensure Sequelize and MySQL are configured.");
    }
    return { WorkoutPlanModel, WorkoutDraftModel };
  };

  const getWorkoutOverview = async (userId) => {
    const { WorkoutPlanModel: plansModel, WorkoutDraftModel: draftsModel } = requireModels();
    const [dbPlans, dbDraft, dbUser] = await Promise.all([
      plansModel.findAll({ where: { user_id: userId }, order: [["updated_at", "DESC"]] }),
      draftsModel.findByPk(userId),
      UserModel ? UserModel.findByPk(userId) : Promise.resolve(null),
    ]);

    return sanitizeWorkoutState({
      goals: {
        weekly: Number(dbUser?.weekly_workout_goal ?? 3),
        monthly: Number(dbUser?.monthly_workout_goal ?? 12),
      },
      settings: {
        name: dbDraft?.name || "My training session",
        goalMinutes: Number(dbDraft?.goal_minutes ?? 45),
        configs: {},
        completed: [],
      },
      plans: dbPlans.map(mapPlanRow),
    });
  };

  const updateDraft = async (userId, draftFields) => {
    const { WorkoutDraftModel: draftsModel } = requireModels();
    await draftsModel.upsert({
      user_id: userId,
      name: draftFields.name,
      goal_minutes: draftFields.goalMinutes,
    });
    const workout = await getWorkoutOverview(userId);
    return { draft: workout.settings, workout };
  };

  const createPlan = async (userId, fields) => {
    const { WorkoutPlanModel: plansModel } = requireModels();
    const created = await plansModel.create({
      id: crypto.randomUUID(),
      user_id: userId,
      name: fields.name,
      description: fields.description,
    });
    return { plan: mapPlanRow(created), plans: (await getWorkoutOverview(userId)).plans };
  };

  const updatePlan = async (userId, planId, fields) => {
    const { WorkoutPlanModel: plansModel } = requireModels();
    const [affected] = await plansModel.update(
      { name: fields.name, description: fields.description },
      { where: { id: planId, user_id: userId } }
    );
    if (affected === 0) return null;
    const updated = await plansModel.findOne({ where: { id: planId, user_id: userId } });
    return {
      plan: updated ? mapPlanRow(updated) : { id: planId, ...fields },
      plans: (await getWorkoutOverview(userId)).plans,
    };
  };

  const deletePlan = async (userId, planId) => {
    const { WorkoutPlanModel: plansModel } = requireModels();
    const affected = await plansModel.destroy({ where: { id: planId, user_id: userId } });
    return { deleted: affected > 0, plans: (await getWorkoutOverview(userId)).plans };
  };

  const replacePlans = async (userId, rawPlans, transaction = undefined) => {
    const { WorkoutPlanModel: plansModel } = requireModels();
    const incoming = Array.isArray(rawPlans) ? rawPlans.slice(0, 200) : [];
    const existingIds = new Set(
      (await plansModel.findAll({ where: { user_id: userId }, transaction })).map((r) => String(r.id))
    );
    const nextIds = new Set();

    for (const rawPlan of incoming) {
      const normalized = normalizePlanPayload(rawPlan);
      if (!normalized) continue;
      const planId =
        typeof rawPlan?.id === "string" && rawPlan.id.trim()
          ? rawPlan.id.trim().slice(0, 36)
          : crypto.randomUUID();
      nextIds.add(planId);

      if (existingIds.has(planId)) {
        await plansModel.update(
          { name: normalized.name, description: normalized.description },
          { where: { id: planId, user_id: userId }, transaction }
        );
      } else {
        await plansModel.create(
          { id: planId, user_id: userId, name: normalized.name, description: normalized.description },
          { transaction }
        );
      }
    }

    for (const existingId of existingIds) {
      if (!nextIds.has(existingId)) {
        await plansModel.destroy({ where: { id: existingId, user_id: userId }, transaction });
      }
    }
  };

  return { getWorkoutOverview, updateDraft, createPlan, updatePlan, deletePlan, replacePlans };
};
