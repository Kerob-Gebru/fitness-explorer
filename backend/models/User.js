// Define how Sequelize represents rows from the users, user_profiles, and
// auth_sessions tables, along with canonical schema descriptors, row helpers,
// and the SQL auth/user-state store used by authController.
import { Favorite, createFavoriteStore } from "./Favorite.js";
import {
  WorkoutDraft,
  WorkoutPlan,
  createWorkoutStore,
  normalizeDraftPayload,
} from "./Workout.js";
import {
  createPasswordResetStore,
  extractValidGoalUpdates,
} from "../utils/authHelpers.js";

// Canonical schema descriptor for the `user_profiles` database table.
// Shared between the Sequelize model (`UserProfile`), controllers, backend
// handlers, and the local Express preview store so both environments enforce identical fields.

export const USER_PROFILE_TABLE_NAME = "user_profiles";

export const USER_PROFILE_COLUMNS = Object.freeze({
  user_id: {
    type: "BIGINT.UNSIGNED",
    primaryKey: true,
    allowNull: false,
    references: { table: "users", column: "id" },
    description: "One-to-one primary/foreign key referencing users.id.",
  },
  first_name: {
    type: "VARCHAR(40)",
    allowNull: false,
    description: "Member given name displayed on profile overview.",
  },
  last_name: {
    type: "VARCHAR(40)",
    allowNull: false,
    description: "Member family name displayed on profile overview.",
  },
  phone: {
    type: "VARCHAR(30)",
    allowNull: false,
    description: "Optional member contact phone number.",
  },
  handle: {
    type: "VARCHAR(40)",
    allowNull: false,
    description: "Athlete @handle displayed under profile summary.",
  },
  location: {
    type: "VARCHAR(80)",
    allowNull: false,
    description: "Member city, studio, or home gym location.",
  },
  bio: {
    type: "VARCHAR(240)",
    allowNull: false,
    description: "Short training focus or personal fitness bio.",
  },
  avatar_url: {
    type: "VARCHAR(255)",
    allowNull: true,
    description: "Relative URL to uploaded profile photo under /uploads/.",
  },
  weight_kg: {
    type: "DECIMAL(5,1)",
    allowNull: true,
    description: "Current body weight normalized to kilograms.",
  },
  target_weight_kg: {
    type: "DECIMAL(5,1)",
    allowNull: true,
    description: "Goal body weight normalized to kilograms.",
  },
  height_cm: {
    type: "DECIMAL(5,1)",
    allowNull: true,
    description: "Member height normalized to centimeters.",
  },
  resting_heart_rate: {
    type: "SMALLINT.UNSIGNED",
    allowNull: true,
    description: "Resting heart rate in beats per minute (30-220).",
  },
  units: {
    type: "ENUM('metric','imperial')",
    allowNull: false,
    description: "Preferred measurement display system (metric or imperial).",
  },
  latest_measurement_date: {
    type: "DATEONLY",
    allowNull: true,
    description: "Calendar date (YYYY-MM-DD) of the latest body check-in.",
  },
  created_at: {
    type: "DATE(3)",
    allowNull: false,
    description: "UTC creation timestamp.",
  },
  updated_at: {
    type: "DATE(3)",
    allowNull: false,
    description: "UTC last-modified timestamp.",
  },
});

export const USER_PROFILE_INDEXES = Object.freeze([
  { name: "user_profiles_handle_idx", fields: ["handle"] },
  { name: "user_profiles_location_idx", fields: ["location"] },
]);

export const USER_PROFILE_TABLE_METADATA = Object.freeze({
  tableName: USER_PROFILE_TABLE_NAME,
  columns: Object.entries(USER_PROFILE_COLUMNS).map(([name, spec]) => ({
    name,
    type: spec.type,
    nullable: Boolean(spec.allowNull),
    primaryKey: Boolean(spec.primaryKey),
    unique: Boolean(spec.unique),
    references: spec.references || null,
    description: spec.description,
  })),
  indexes: USER_PROFILE_INDEXES,
});

const sanitizeNullableNumber = (value, min, max, integer = false) => {
  if (value === "" || value === null || value === undefined) return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  const clamped = Math.min(max, Math.max(min, num));
  return integer ? Math.round(clamped) : Math.round(clamped * 10) / 10;
};

const sanitizeAvatarUrl = (value) => {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^\/uploads\/[a-zA-Z0-9._-]+$/.test(trimmed)) return trimmed;
  return "";
};

const sanitizeDateString = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || Number.isNaN(Date.parse(trimmed))) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  return new Date(trimmed).toISOString().slice(0, 10);
};

export const sanitizeProfilePayload = (rawProfile) => {
  const input =
    rawProfile && typeof rawProfile === "object" && !Array.isArray(rawProfile) ? rawProfile : {};
  return {
    firstName: typeof input.firstName === "string" ? input.firstName.trim().slice(0, 40) : "",
    lastName: typeof input.lastName === "string" ? input.lastName.trim().slice(0, 40) : "",
    phone: typeof input.phone === "string" ? input.phone.trim().slice(0, 30) : "",
    handle: typeof input.handle === "string" ? input.handle.trim().slice(0, 40) : "",
    location: typeof input.location === "string" ? input.location.trim().slice(0, 80) : "",
    bio: typeof input.bio === "string" ? input.bio.trim().slice(0, 240) : "",
    avatarUrl: sanitizeAvatarUrl(input.avatarUrl),
    weightKg: sanitizeNullableNumber(input.weightKg, 20, 400),
    targetWeightKg: sanitizeNullableNumber(input.targetWeightKg, 20, 400),
    heightCm: sanitizeNullableNumber(input.heightCm, 80, 260),
    restingHeartRate: sanitizeNullableNumber(input.restingHeartRate, 30, 220, true),
    units: input.units === "imperial" ? "imperial" : "metric",
    latestMeasurementDate: sanitizeDateString(input.latestMeasurementDate),
  };
};

const toIsoTimestamp = (value, fallback) => {
  if (!value) return fallback;
  return value instanceof Date ? value.toISOString() : String(value);
};

export const buildUserProfileRow = ({
  user_id,
  created_at = null,
  now = new Date(),
  ...rawProfile
}) => {
  const sanitized = sanitizeProfilePayload(rawProfile);
  const isoNow = toIsoTimestamp(now, new Date().toISOString());
  const isoCreated = toIsoTimestamp(created_at, isoNow);

  return {
    user_id: Number(user_id),
    first_name: sanitized.firstName,
    last_name: sanitized.lastName,
    phone: sanitized.phone,
    handle: sanitized.handle,
    location: sanitized.location,
    bio: sanitized.bio,
    avatar_url: sanitized.avatarUrl || null,
    weight_kg: sanitized.weightKg,
    target_weight_kg: sanitized.targetWeightKg,
    height_cm: sanitized.heightCm,
    resting_heart_rate: sanitized.restingHeartRate,
    units: sanitized.units,
    latest_measurement_date: sanitized.latestMeasurementDate,
    created_at: isoCreated,
    updated_at: isoNow,
  };
};

export const mapProfileRowToClient = (row) => {
  if (!row || typeof row !== "object") return null;
  const plain = typeof row.get === "function" ? row.get({ plain: true }) : row;
  return sanitizeProfilePayload({
    firstName: plain.first_name ?? plain.firstName,
    lastName: plain.last_name ?? plain.lastName,
    phone: plain.phone,
    handle: plain.handle,
    location: plain.location,
    bio: plain.bio,
    avatarUrl: plain.avatar_url ?? plain.avatarUrl ?? "",
    weightKg: plain.weight_kg ?? plain.weightKg,
    targetWeightKg: plain.target_weight_kg ?? plain.targetWeightKg,
    heightCm: plain.height_cm ?? plain.heightCm,
    restingHeartRate: plain.resting_heart_rate ?? plain.restingHeartRate,
    units: plain.units,
    latestMeasurementDate: plain.latest_measurement_date ?? plain.latestMeasurementDate,
  });
};

// Canonical schema descriptor for the `auth_sessions` database table.
// Shared between the Sequelize model (`AuthSession`), backend routes, and
// the local Express preview store so both environments enforce identical fields.

export const AUTH_SESSION_TABLE_NAME = "auth_sessions";

export const AUTH_SESSION_COLUMNS = Object.freeze({
  id: {
    type: "CHAR(36)",
    primaryKey: true,
    allowNull: false,
    description: "UUIDv4 session identifier generated by the server.",
  },
  user_id: {
    type: "BIGINT.UNSIGNED",
    allowNull: false,
    references: { table: "users", column: "id" },
    description: "Foreign key to the owning account in users.id.",
  },
  refresh_token_hash: {
    type: "CHAR(64)",
    allowNull: false,
    unique: true,
    description: "SHA-256 hex digest of the opaque refresh token.",
  },
  expires_at: {
    type: "DATE(3)",
    allowNull: false,
    description: "UTC timestamp when this session expires.",
  },
  revoked_at: {
    type: "DATE(3)",
    allowNull: true,
    description: "UTC timestamp when revoked or rotated; null while active.",
  },
  last_used_at: {
    type: "DATE(3)",
    allowNull: true,
    description: "UTC timestamp of the most recent refresh or login activity.",
  },
  token_family_id: {
    type: "CHAR(36)",
    allowNull: false,
    description: "UUIDv4 family identifier grouping rotated refresh tokens.",
  },
  replaced_by_session_id: {
    type: "CHAR(36)",
    allowNull: true,
    references: { table: "auth_sessions", column: "id" },
    description: "Self-FK pointing to the newer session after token rotation.",
  },
  created_at: {
    type: "DATE(3)",
    allowNull: false,
    description: "UTC creation timestamp.",
  },
  updated_at: {
    type: "DATE(3)",
    allowNull: false,
    description: "UTC last-modified timestamp.",
  },
});

export const AUTH_SESSION_INDEXES = Object.freeze([
  { name: "auth_sessions_refresh_token_unique", unique: true, fields: ["refresh_token_hash"] },
  { name: "auth_sessions_user_expiry", fields: ["user_id", "expires_at"] },
  { name: "auth_sessions_user_family_revoked", fields: ["user_id", "token_family_id", "revoked_at"] },
  { name: "auth_sessions_replaced_by_session", fields: ["replaced_by_session_id"] },
]);

export const AUTH_SESSION_TABLE_METADATA = Object.freeze({
  tableName: AUTH_SESSION_TABLE_NAME,
  columns: Object.entries(AUTH_SESSION_COLUMNS).map(([name, spec]) => ({
    name,
    type: spec.type,
    nullable: Boolean(spec.allowNull),
    primaryKey: Boolean(spec.primaryKey),
    unique: Boolean(spec.unique),
    references: spec.references || null,
    description: spec.description,
  })),
  indexes: AUTH_SESSION_INDEXES,
});

export const buildAuthSessionRow = ({
  id,
  user_id,
  refresh_token_hash,
  expires_at,
  revoked_at = null,
  last_used_at = null,
  token_family_id,
  replaced_by_session_id = null,
  now = new Date(),
}) => {
  const isoNow = now instanceof Date ? now.toISOString() : String(now);
  const isoExpires = expires_at instanceof Date ? expires_at.toISOString() : String(expires_at);

  return {
    id: String(id),
    user_id: Number(user_id),
    refresh_token_hash: String(refresh_token_hash),
    expires_at: isoExpires,
    revoked_at: revoked_at ? new Date(revoked_at).toISOString() : null,
    last_used_at: last_used_at ? new Date(last_used_at).toISOString() : null,
    token_family_id: String(token_family_id),
    replaced_by_session_id: replaced_by_session_id ? String(replaced_by_session_id) : null,
    created_at: isoNow,
    updated_at: isoNow,
  };
};

const initUserModels = async () => {
  try {
    const [{ DataTypes }, { default: sequelize }] = await Promise.all([
      import("sequelize"),
      import("../config/db.js"),
    ]);

    // This model describes the existing users table; it does not create or alter
    // it. Attribute names match the existing snake_case column names.
    const UserModel = sequelize.define(
    "User",
    {
      // Auto-incrementing primary key generated by the database.
      id: {
        type: DataTypes.BIGINT.UNSIGNED,
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      // Unique login identifier for each account.
      email: {
        type: DataTypes.STRING(254),
        allowNull: false,
        unique: true,
      },
      // Name shown in the application.
      display_name: {
        type: DataTypes.STRING(80),
        allowNull: false,
      },
      // Only a password hash is stored, never the plaintext password.
      password_hash: {
        type: DataTypes.STRING(255),
        allowNull: false,
      },
      // Defaults match the application's current weekly and monthly targets.
      weekly_workout_goal: {
        type: DataTypes.TINYINT.UNSIGNED,
        allowNull: false,
        defaultValue: 3,
      },
      monthly_workout_goal: {
        type: DataTypes.SMALLINT.UNSIGNED,
        allowNull: false,
        defaultValue: 12,
      },
      // New accounts are active unless explicitly deactivated.
      is_active: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      created_at: {
        type: DataTypes.DATE(3),
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      updated_at: {
        type: DataTypes.DATE(3),
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
    },
    {
      // Explicit mapping avoids Sequelize guessing a table name.
      tableName: "users",
      // Sequelize manages timestamps using the table's existing column names.
      timestamps: true,
      createdAt: "created_at",
      updatedAt: "updated_at",
    }
  );

    // This model describes the user_profiles table; attribute names match snake_case columns.
    const UserProfileModel = sequelize.define(
    "UserProfile",
    {
      // One profile row per user; deleting the user deletes their profile.
      user_id: {
        type: DataTypes.BIGINT.UNSIGNED,
        primaryKey: true,
        allowNull: false,
        references: { model: "users", key: "id" },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },
      first_name: {
        type: DataTypes.STRING(40),
        allowNull: false,
        defaultValue: "",
      },
      last_name: {
        type: DataTypes.STRING(40),
        allowNull: false,
        defaultValue: "",
      },
      phone: {
        type: DataTypes.STRING(30),
        allowNull: false,
        defaultValue: "",
      },
      handle: {
        type: DataTypes.STRING(40),
        allowNull: false,
        defaultValue: "",
      },
      location: {
        type: DataTypes.STRING(80),
        allowNull: false,
        defaultValue: "",
      },
      bio: {
        type: DataTypes.STRING(240),
        allowNull: false,
        defaultValue: "",
      },
      avatar_url: {
        type: DataTypes.STRING(255),
        allowNull: true,
        defaultValue: null,
      },
      weight_kg: {
        type: DataTypes.DECIMAL(5, 1),
        allowNull: true,
        defaultValue: null,
      },
      target_weight_kg: {
        type: DataTypes.DECIMAL(5, 1),
        allowNull: true,
        defaultValue: null,
      },
      height_cm: {
        type: DataTypes.DECIMAL(5, 1),
        allowNull: true,
        defaultValue: null,
      },
      resting_heart_rate: {
        type: DataTypes.SMALLINT.UNSIGNED,
        allowNull: true,
        defaultValue: null,
      },
      units: {
        type: DataTypes.ENUM("metric", "imperial"),
        allowNull: false,
        defaultValue: "metric",
      },
      latest_measurement_date: {
        type: DataTypes.DATEONLY,
        allowNull: true,
        defaultValue: null,
      },
      created_at: {
        type: DataTypes.DATE(3),
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      updated_at: {
        type: DataTypes.DATE(3),
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
    },
    {
      tableName: USER_PROFILE_TABLE_NAME,
      timestamps: true,
      createdAt: "created_at",
      updatedAt: "updated_at",
      indexes: USER_PROFILE_INDEXES.map((index) => ({ ...index })),
    }
  );

    // This model describes the existing auth_sessions table; it does not create or
    // alter it. Attribute names match the existing snake_case column names.
    const AuthSessionModel = sequelize.define(
    "AuthSession",
    {
      // Session identifier generated by the application, not by the database.
      id: {
        type: DataTypes.CHAR(36),
        primaryKey: true,
        allowNull: false,
      },
      // Owner of the session; deleting the user deletes their sessions.
      user_id: {
        type: DataTypes.BIGINT.UNSIGNED,
        allowNull: false,
        references: { model: "users", key: "id" },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },
      // Only a hash of the refresh token is stored.
      refresh_token_hash: {
        type: DataTypes.CHAR(64),
        allowNull: false,
      },
      // The session becomes invalid after this time.
      expires_at: {
        type: DataTypes.DATE(3),
        allowNull: false,
      },
      // Set when the session is explicitly revoked; null means not revoked.
      revoked_at: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },
      // Updated when the refresh token is used.
      last_used_at: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },
      // Groups rotated refresh tokens so reuse can revoke the whole family.
      // Existing rows were backfilled by the migration; new sessions must supply
      // a value from the application because the column has no database default.
      token_family_id: {
        type: DataTypes.CHAR(36),
        allowNull: false,
      },
      // The session that superseded this one after rotation; null while current.
      replaced_by_session_id: {
        type: DataTypes.CHAR(36),
        allowNull: true,
        references: { model: "auth_sessions", key: "id" },
        onUpdate: "CASCADE",
        onDelete: "SET NULL",
      },
      created_at: {
        type: DataTypes.DATE(3),
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      updated_at: {
        type: DataTypes.DATE(3),
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
    },
    {
      // Explicit mapping avoids Sequelize guessing a table name.
      tableName: AUTH_SESSION_TABLE_NAME,
      // Sequelize manages timestamps using the table's existing column names.
      timestamps: true,
      createdAt: "created_at",
      updatedAt: "updated_at",
      // Match the token, lookup, rotation-family, and replacement indexes.
      indexes: AUTH_SESSION_INDEXES.map((index) => ({ ...index })),
    }
  );

    // Model-level query and rotation helpers used by authController.
    UserModel.findByEmail = (email) => UserModel.findOne({ where: { email } });

    UserModel.updateAccountProfile = async (userId, { displayName, email } = {}) => {
      const user = await UserModel.findByPk(userId);
      if (!user) return null;
      const updates = {};
      if (typeof displayName === "string" && displayName) {
        updates.display_name = displayName;
      }
      if (typeof email === "string" && email && email !== user.email) {
        updates.email = email;
      }
      if (Object.keys(updates).length > 0) {
        await user.update(updates);
      }
      return user;
    };

    UserModel.updatePasswordHash = async (userId, passwordHash) => {
      const user = await UserModel.findByPk(userId);
      if (!user) return null;
      await user.update({ password_hash: passwordHash });
      return user;
    };

    AuthSessionModel.findByRefreshHash = (refreshTokenHash) =>
      AuthSessionModel.findOne({ where: { refresh_token_hash: refreshTokenHash } });

    AuthSessionModel.createForUser = ({ id, userId, refreshTokenHash, expiresAt, tokenFamilyId }) =>
      AuthSessionModel.create({
        id,
        user_id: userId,
        refresh_token_hash: refreshTokenHash,
        expires_at: expiresAt,
        last_used_at: new Date(),
        token_family_id: tokenFamilyId,
      });

    AuthSessionModel.rotateToken = async ({
      oldSessionId,
      newSessionId,
      newRefreshTokenHash,
      newExpiresAt,
    }) =>
      sequelize.transaction(async (transaction) => {
        const existing = await AuthSessionModel.findByPk(oldSessionId, { transaction });
        if (!existing) return null;

        const now = new Date();
        await existing.update(
          {
            revoked_at: now,
            last_used_at: now,
            replaced_by_session_id: newSessionId,
          },
          { transaction }
        );

        return AuthSessionModel.create(
          {
            id: newSessionId,
            user_id: existing.user_id,
            refresh_token_hash: newRefreshTokenHash,
            expires_at: newExpiresAt,
            last_used_at: now,
            token_family_id: existing.token_family_id,
            replaced_by_session_id: null,
          },
          { transaction }
        );
      });

    AuthSessionModel.revokeById = async (sessionId, userId = null) => {
      const where = { id: sessionId };
      if (userId !== null) {
        where.user_id = userId;
      }
      const existing = await AuthSessionModel.findOne({ where });
      if (!existing) return false;

      if (!existing.revoked_at) {
        await existing.update({ revoked_at: new Date() });
      }
      return true;
    };

    AuthSessionModel.revokeFamily = async (userId, tokenFamilyId) => {
      const [updatedCount] = await AuthSessionModel.update(
        { revoked_at: new Date() },
        {
          where: {
            user_id: userId,
            token_family_id: tokenFamilyId,
            revoked_at: null,
          },
        }
      );
      return updatedCount;
    };

    AuthSessionModel.revokeAllForUser = async (userId) => {
      const [updatedCount] = await AuthSessionModel.update(
        { revoked_at: new Date() },
        {
          where: {
            user_id: userId,
            revoked_at: null,
          },
        }
      );
      return updatedCount;
    };

    return { User: UserModel, UserProfile: UserProfileModel, AuthSession: AuthSessionModel };
  } catch (error) {
    // Allow schema metadata and row helpers in this module to be imported in
    // unit test environments where sequelize is not installed.
    if (error?.code !== "ERR_MODULE_NOT_FOUND") {
      throw error;
    }
    return { User: null, UserProfile: null, AuthSession: null };
  }
};

const userModels = await initUserModels();

export const User = userModels.User;
export const UserProfile = userModels.UserProfile;
export const AuthSession = userModels.AuthSession;

export const createSqlAuthStore = ({
  UserModel = User,
  UserProfileModel = UserProfile,
  AuthSessionModel = AuthSession,
  FavoriteModel = Favorite,
  WorkoutPlanModel = WorkoutPlan,
  WorkoutDraftModel = WorkoutDraft,
  resetStore = createPasswordResetStore(),
} = {}) => {
  const requireAuthModels = () => {
    if (!UserModel || !AuthSessionModel) {
      throw new Error("Database models are unavailable. Ensure Sequelize and MySQL are configured.");
    }
    return { UserModel, UserProfileModel, AuthSessionModel };
  };

  const favoriteStore = FavoriteModel ? createFavoriteStore(FavoriteModel) : null;
  const workoutStore =
    WorkoutPlanModel && WorkoutDraftModel
      ? createWorkoutStore({ WorkoutPlanModel, WorkoutDraftModel, UserModel })
      : null;

  const loadExtendedProfile = async (userId) => {
    if (!UserProfileModel) return sanitizeProfilePayload({});
    const row = await UserProfileModel.findByPk(userId);
    return row ? mapProfileRowToClient(row) : sanitizeProfilePayload({});
  };

  const saveExtendedProfile = async (userId, updates = {}) => {
    const current = await loadExtendedProfile(userId);
    const merged = sanitizeProfilePayload({ ...current, ...updates });
    if (UserProfileModel) {
      await UserProfileModel.upsert(buildUserProfileRow({ user_id: userId, ...merged }));
    }
    return merged;
  };

  const updateAvatar = async (userId, avatarUrl = "") => {
    if (!UserProfileModel) return null;
    const existing = await UserProfileModel.findByPk(userId);
    if (existing) {
      await existing.update({ avatar_url: avatarUrl || null });
      return mapProfileRowToClient(existing);
    }
    if (avatarUrl) {
      await UserProfileModel.upsert(buildUserProfileRow({ user_id: userId, avatarUrl }));
    }
    return loadExtendedProfile(userId);
  };

  return {
    findUserByEmail: (email) => requireAuthModels().UserModel.findByEmail(email),
    findUserById: (id) => requireAuthModels().UserModel.findByPk(id),
    createUser: ({ email, displayName, passwordHash }) =>
      requireAuthModels().UserModel.create({
        email,
        display_name: displayName,
        password_hash: passwordHash,
      }),
    updateUserProfile: (userId, fields) =>
      requireAuthModels().UserModel.updateAccountProfile(userId, fields),
    updateUserPassword: (userId, passwordHash) =>
      requireAuthModels().UserModel.updatePasswordHash(userId, passwordHash),
    deleteUser: async (userId) => {
      const { UserModel: users, UserProfileModel: profiles, AuthSessionModel: sessions } =
        requireAuthModels();
      const runDelete = async (transaction) => {
        if (profiles) {
          await profiles.destroy({ where: { user_id: userId }, transaction });
        }
        await sessions.destroy({ where: { user_id: userId }, transaction });
        const affected = await users.destroy({ where: { id: userId }, transaction });
        return affected > 0;
      };
      return users.sequelize?.transaction
        ? users.sequelize.transaction(runDelete)
        : runDelete(undefined);
    },
    createSession: (payload) => requireAuthModels().AuthSessionModel.createForUser(payload),
    findSessionById: (sessionId) => requireAuthModels().AuthSessionModel.findByPk(sessionId),
    findSessionByRefreshHash: (hash) =>
      requireAuthModels().AuthSessionModel.findByRefreshHash(hash),
    rotateSession: (payload) => requireAuthModels().AuthSessionModel.rotateToken(payload),
    revokeSessionById: (sessionId, userId = null) =>
      requireAuthModels().AuthSessionModel.revokeById(sessionId, userId),
    revokeFamily: (userId, tokenFamilyId) =>
      requireAuthModels().AuthSessionModel.revokeFamily(userId, tokenFamilyId),
    revokeAllSessionsForUser: (userId) =>
      requireAuthModels().AuthSessionModel.revokeAllForUser(userId),
    createPasswordReset: (payload) => resetStore.createPasswordReset(payload),
    findActivePasswordResetByEmail: (email) => resetStore.findActivePasswordResetByEmail(email),
    recordPasswordResetFailure: (resetId, maxAttempts) =>
      resetStore.recordPasswordResetFailure(resetId, maxAttempts),
    consumePasswordReset: (resetId) => resetStore.consumePasswordReset(resetId),
    loadExtendedProfile,
    saveExtendedProfile,
    updateAvatar,
    getUserState: async (userId) => {
      const { UserModel: users, UserProfileModel: profiles } = requireAuthModels();
      const [user, profileRow, favorites, workout] = await Promise.all([
        users.findByPk(userId),
        profiles ? profiles.findByPk(userId) : Promise.resolve(null),
        favoriteStore ? favoriteStore.listFavorites(userId) : Promise.resolve([]),
        workoutStore ? workoutStore.getWorkoutOverview(userId) : Promise.resolve(null),
      ]);

      const hasDefaultGoals =
        Number(user?.weekly_workout_goal ?? 3) === 3 &&
        Number(user?.monthly_workout_goal ?? 12) === 12;
      const hasPlans = Boolean(workout?.plans?.length);
      const hasCustomDraft =
        Boolean(workout?.settings?.name && workout.settings.name !== "My training session") ||
        Number(workout?.settings?.goalMinutes ?? 45) !== 45;

      if (!profileRow && favorites.length === 0 && !hasPlans && !hasCustomDraft && hasDefaultGoals) {
        return null;
      }

      return {
        favorites,
        recentExercises: [],
        profile: profileRow ? mapProfileRowToClient(profileRow) : sanitizeProfilePayload({}),
        workout: workout || {},
        updatedAt: profileRow?.updated_at || user?.updated_at || null,
      };
    },
    saveUserState: async (userId, nextState) => {
      const { UserModel: users, UserProfileModel: profiles } = requireAuthModels();
      const runSave = async (transaction) => {
        let updatedUser = await users.findByPk(userId, { transaction });
        const goalUpdates = extractValidGoalUpdates(nextState?.workout?.goals);
        if (updatedUser && Object.keys(goalUpdates).length > 0) {
          await updatedUser.update(goalUpdates, { transaction });
        }

        const profile = sanitizeProfilePayload(nextState?.profile);
        if (profiles) {
          await profiles.upsert(buildUserProfileRow({ user_id: userId, ...profile }), {
            transaction,
          });
        }

        if (WorkoutDraftModel) {
          const draft = normalizeDraftPayload(nextState?.workout?.settings);
          await WorkoutDraftModel.upsert(
            { user_id: userId, name: draft.name, goal_minutes: draft.goalMinutes },
            { transaction }
          );
        }

        if (favoriteStore) {
          await favoriteStore.replaceFavorites(userId, nextState?.favorites, transaction);
        }
        if (workoutStore) {
          await workoutStore.replacePlans(userId, nextState?.workout?.plans, transaction);
        }

        const now = new Date().toISOString();
        return {
          record: { ...nextState, profile, updatedAt: now },
          profile,
          user: updatedUser,
        };
      };

      return users.sequelize?.transaction
        ? users.sequelize.transaction(runSave)
        : runSave(undefined);
    },
  };
};

export default User;
