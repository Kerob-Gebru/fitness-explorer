/**
 * auth.test.js
 *
 * Unit tests for the authentication, user-state, favorite, and workout
 * controllers, run with node:test. Covers the auth_sessions and user_profiles
 * schema definitions, password hashing and access token sign/verify
 * round-trips, the full register -> login -> refresh-rotate -> token-reuse
 * family-revocation flow, profile/profileDelete, and favoriteController /
 * workoutController CRUD.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  REFRESH_COOKIE_NAME,
  hashPassword,
  hashRefreshToken,
  isUniqueConstraintError,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from "../utils/authHelpers.js";
import {
  changePassword,
  forgotPassword,
  getUserState,
  login,
  profile,
  profileDelete,
  refresh,
  register,
  requireAuth,
  resetPassword,
  restore,
  saveUserState,
  setAuthStore,
} from "../controllers/authController.js";
import {
  addFavorite,
  getFavorites,
  removeFavorite,
  setFavoriteStore,
} from "../controllers/favoriteController.js";
import {
  createWorkoutPlan,
  deleteWorkoutPlan,
  getWorkouts,
  setWorkoutStore,
  updateWorkoutDraft,
  updateWorkoutPlan,
} from "../controllers/workoutController.js";
import { createFavoriteStore } from "../models/Favorite.js";
import { createWorkoutStore } from "../models/Workout.js";
import {
  AUTH_SESSION_COLUMNS,
  AUTH_SESSION_INDEXES,
  AUTH_SESSION_TABLE_METADATA,
  AUTH_SESSION_TABLE_NAME,
  USER_PROFILE_COLUMNS,
  USER_PROFILE_INDEXES,
  USER_PROFILE_TABLE_METADATA,
  USER_PROFILE_TABLE_NAME,
  buildAuthSessionRow,
  buildUserProfileRow,
  createSqlAuthStore,
  mapProfileRowToClient,
} from "../models/User.js";

const createMemoryAuthStore = () => {
  let nextUserId = 1;
  const users = [];
  const sessions = [];
  const passwordResets = [];
  const userStates = new Map();

  return {
    findUserByEmail: async (email) => users.find((u) => u.email === email) || null,
    findUserById: async (id) => users.find((u) => Number(u.id) === Number(id)) || null,
    createUser: async ({ email, displayName, passwordHash }) => {
      if (users.some((u) => u.email === email)) {
        const error = new Error("Conflict");
        error.code = "EMAIL_CONFLICT";
        throw error;
      }
      const now = new Date().toISOString();
      const user = {
        id: nextUserId++,
        email,
        display_name: displayName,
        avatar_url: null,
        password_hash: passwordHash,
        weekly_workout_goal: 3,
        monthly_workout_goal: 12,
        is_active: true,
        created_at: now,
        updated_at: now,
      };
      users.push(user);
      return user;
    },
    updateUserProfile: async (userId, { displayName, email, avatarUrl } = {}) => {
      const user = users.find((u) => Number(u.id) === Number(userId));
      if (!user) return null;
      if (email && email !== user.email) {
        if (users.some((u) => u.email === email && Number(u.id) !== Number(userId))) {
          const error = new Error("Conflict");
          error.code = "EMAIL_CONFLICT";
          throw error;
        }
        user.email = email;
      }
      if (displayName) user.display_name = displayName;
      if (avatarUrl !== undefined) user.avatar_url = avatarUrl || null;
      user.updated_at = new Date().toISOString();
      return user;
    },
    updateUserPassword: async (userId, passwordHash) => {
      const user = users.find((u) => Number(u.id) === Number(userId));
      if (!user) return null;
      user.password_hash = passwordHash;
      user.updated_at = new Date().toISOString();
      return user;
    },
    deleteUser: async (userId) => {
      const idx = users.findIndex((u) => Number(u.id) === Number(userId));
      if (idx < 0) return false;
      users.splice(idx, 1);
      userStates.delete(String(userId));
      return true;
    },
    createSession: async ({ id, userId, refreshTokenHash, expiresAt, tokenFamilyId }) => {
      const row = buildAuthSessionRow({
        id,
        user_id: userId,
        refresh_token_hash: refreshTokenHash,
        expires_at: expiresAt,
        last_used_at: new Date(),
        token_family_id: tokenFamilyId,
      });
      sessions.push(row);
      return row;
    },
    findSessionById: async (sessionId) => sessions.find((s) => s.id === sessionId) || null,
    findSessionByRefreshHash: async (refreshTokenHash) =>
      sessions.find((s) => s.refresh_token_hash === refreshTokenHash) || null,
    rotateSession: async ({ oldSessionId, newSessionId, newRefreshTokenHash, newExpiresAt }) => {
      const existing = sessions.find((s) => s.id === oldSessionId);
      if (!existing) return null;
      const now = new Date();
      existing.revoked_at = now.toISOString();
      existing.last_used_at = now.toISOString();
      existing.replaced_by_session_id = newSessionId;
      existing.updated_at = now.toISOString();

      const nextRow = buildAuthSessionRow({
        id: newSessionId,
        user_id: existing.user_id,
        refresh_token_hash: newRefreshTokenHash,
        expires_at: newExpiresAt,
        last_used_at: now,
        token_family_id: existing.token_family_id,
      });
      sessions.push(nextRow);
      return nextRow;
    },
    revokeSessionById: async (sessionId, userId = null) => {
      const target = sessions.find(
        (s) => s.id === sessionId && (userId === null || Number(s.user_id) === Number(userId))
      );
      if (!target) return false;
      target.revoked_at = new Date().toISOString();
      return true;
    },
    revokeFamily: async (userId, tokenFamilyId) => {
      let count = 0;
      for (const s of sessions) {
        if (Number(s.user_id) === Number(userId) && s.token_family_id === tokenFamilyId && !s.revoked_at) {
          s.revoked_at = new Date().toISOString();
          count += 1;
        }
      }
      return count;
    },
    revokeAllSessionsForUser: async (userId) => {
      let count = 0;
      for (const s of sessions) {
        if (Number(s.user_id) === Number(userId) && !s.revoked_at) {
          s.revoked_at = new Date().toISOString();
          count += 1;
        }
      }
      return count;
    },
    createPasswordReset: async ({ id, userId, email, codeHash, expiresAt }) => {
      const now = new Date().toISOString();
      for (const entry of passwordResets) {
        if (!entry.used_at && (Number(entry.user_id) === Number(userId) || entry.email === email)) {
          entry.used_at = now;
        }
      }
      const record = {
        id,
        user_id: userId,
        email,
        code_hash: codeHash,
        expires_at: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt),
        used_at: null,
        attempts: 0,
      };
      passwordResets.push(record);
      return record;
    },
    findActivePasswordResetByEmail: async (email) =>
      [...passwordResets]
        .reverse()
        .find(
          (entry) =>
            entry.email === email &&
            !entry.used_at &&
            new Date(entry.expires_at).getTime() > Date.now()
        ) || null,
    recordPasswordResetFailure: async (resetId, maxAttempts = 5) => {
      const target = passwordResets.find((entry) => entry.id === resetId);
      if (!target) return null;
      target.attempts += 1;
      if (target.attempts >= maxAttempts) {
        target.used_at = new Date().toISOString();
      }
      return target;
    },
    consumePasswordReset: async (resetId) => {
      const target = passwordResets.find((entry) => entry.id === resetId);
      if (!target) return false;
      target.used_at = new Date().toISOString();
      return true;
    },
    getUserState: async (userId) => userStates.get(String(userId)) || null,
    saveUserState: async (userId, nextState) => {
      const now = new Date().toISOString();
      const record = { ...nextState, updatedAt: now };
      userStates.set(String(userId), record);

      const user = users.find((u) => Number(u.id) === Number(userId)) || null;
      const goals = nextState?.workout?.goals;
      if (user && goals) {
        if (Number.isInteger(goals.weekly)) user.weekly_workout_goal = goals.weekly;
        if (Number.isInteger(goals.monthly)) user.monthly_workout_goal = goals.monthly;
        user.updated_at = now;
      }
      return { record, user };
    },
  };
};

const invokeHandler = (
  handler,
  { method = "POST", body = {}, headers = {}, params = {}, auth = null } = {}
) =>
  new Promise((resolve) => {
    const req = { method, body, headers, params, auth };
    const cookiesSet = {};
    const cookiesCleared = [];
    const res = {
      statusCode: 200,
      cookie: (name, value, options) => {
        cookiesSet[name] = { value, options };
      },
      clearCookie: (name, options) => {
        cookiesCleared.push({ name, options });
      },
      status: (code) => {
        res.statusCode = code;
        return res;
      },
      json: (payload) => {
        resolve({
          status: res.statusCode,
          body: payload,
          cookiesSet,
          cookiesCleared,
        });
      },
    };
    handler(req, res, () => resolve({ status: 200, nextCalled: true, req, cookiesSet, cookiesCleared }));
  });

test("exposes complete auth_sessions table schema definition", () => {
  assert.equal(AUTH_SESSION_TABLE_NAME, "auth_sessions");
  assert.equal(AUTH_SESSION_TABLE_METADATA.columns.length, 10);
  assert.ok(AUTH_SESSION_COLUMNS.id.primaryKey);
  assert.equal(AUTH_SESSION_COLUMNS.refresh_token_hash.type, "CHAR(64)");
  assert.equal(AUTH_SESSION_COLUMNS.token_family_id.type, "CHAR(36)");
  assert.equal(AUTH_SESSION_COLUMNS.replaced_by_session_id.references.table, "auth_sessions");
  assert.equal(AUTH_SESSION_INDEXES.length, 4);
});

test("exposes complete user_profiles table schema, row mappers, and User Sequelize association", async () => {
  assert.equal(USER_PROFILE_TABLE_NAME, "user_profiles");
  assert.equal(USER_PROFILE_TABLE_METADATA.columns.length, 16);
  assert.ok(USER_PROFILE_COLUMNS.user_id.primaryKey);
  assert.equal(USER_PROFILE_COLUMNS.user_id.references.table, "users");
  assert.equal(USER_PROFILE_COLUMNS.user_id.references.column, "id");
  assert.equal(USER_PROFILE_COLUMNS.weight_kg.type, "DECIMAL(5,1)");
  assert.equal(USER_PROFILE_COLUMNS.resting_heart_rate.type, "SMALLINT.UNSIGNED");
  assert.equal(USER_PROFILE_COLUMNS.units.type, "ENUM('metric','imperial')");
  assert.equal(USER_PROFILE_INDEXES.length, 2);

  const row = buildUserProfileRow({
    user_id: 42,
    firstName: "Jamie",
    lastName: "Nelson",
    handle: "@jamie",
    phone: "+1-813-425-8374",
    location: "Austin, TX",
    bio: "Strength & conditioning",
    avatarUrl: "/uploads/avatar-42.png",
    weightKg: 85.44,
    targetWeightKg: 80,
    heightCm: 181,
    restingHeartRate: 62,
    units: "imperial",
    latestMeasurementDate: "2026-09-05T12:00:00.000Z",
  });
  assert.equal(row.user_id, 42);
  assert.equal(row.first_name, "Jamie");
  assert.equal(row.weight_kg, 85.4);
  assert.equal(row.resting_heart_rate, 62);
  assert.equal(row.units, "imperial");
  assert.equal(row.latest_measurement_date, "2026-09-05");

  const mapped = mapProfileRowToClient(row);
  assert.equal(mapped.firstName, "Jamie");
  assert.equal(mapped.lastName, "Nelson");
  assert.equal(mapped.avatarUrl, "/uploads/avatar-42.png");
  assert.equal(mapped.weightKg, 85.4);
  assert.equal(mapped.latestMeasurementDate, "2026-09-05");

  try {
    const { User, UserProfile } = await import("../models/index.js");
    assert.equal(UserProfile.getTableName(), "user_profiles");
    assert.ok(User.associations.profile);
    assert.ok(UserProfile.associations.user);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
    const indexSrc = fs.readFileSync(path.resolve(scriptsDir, "../models/index.js"), "utf8");
    const modelSrc = fs.readFileSync(path.resolve(scriptsDir, "../models/User.js"), "utf8");
    assert.match(modelSrc, /USER_PROFILE_TABLE_NAME/);
    assert.match(indexSrc, /User\.hasOne\(UserProfile/);
    assert.match(indexSrc, /UserProfile\.belongsTo\(User/);
  }
});

test("hashes passwords with scrypt and verifies HMAC bearer tokens", async () => {
  const hash = await hashPassword("Strength2026!");
  assert.ok(hash.startsWith("scrypt$"));
  assert.equal(await verifyPassword("Strength2026!", hash), true);
  assert.equal(await verifyPassword("WrongPassword!", hash), false);

  const token = signAccessToken({ userId: 7, sessionId: "sess-1", email: "a@example.com" });
  const claims = verifyAccessToken(token);
  assert.equal(claims.userId, 7);
  assert.equal(claims.sessionId, "sess-1");
  assert.equal(verifyAccessToken(`${token}tampered`), null);
});

test("handles registration, login, session rotation, and token reuse family revocation", async () => {
  const store = createMemoryAuthStore();
  setAuthStore(store);

  const registerRes = await invokeHandler(register, {
    body: {
      displayName: "Jordan Cole",
      email: "jordan@fitnessexplorer.app",
      password: "Password123!",
    },
  });
  assert.equal(registerRes.status, 201);
  assert.equal(registerRes.body.data.user.email, "jordan@fitnessexplorer.app");
  assert.equal("password_hash" in registerRes.body.data.user, false);
  assert.equal("refresh_token_hash" in registerRes.body.data.session, false);
  assert.ok(registerRes.cookiesSet[REFRESH_COOKIE_NAME]?.value);
  assert.equal(registerRes.cookiesSet[REFRESH_COOKIE_NAME]?.options?.httpOnly, true);

  const firstRefreshToken = registerRes.body.data.refreshToken;
  assert.equal(hashRefreshToken(firstRefreshToken).length, 64);

  const loginRes = await invokeHandler(login, {
    body: {
      email: "jordan@fitnessexplorer.app",
      password: "Password123!",
    },
  });
  assert.equal(loginRes.status, 200);

  const rotateRes = await invokeHandler(refresh, {
    body: { refreshToken: firstRefreshToken },
  });
  assert.equal(rotateRes.status, 200);
  assert.notEqual(rotateRes.body.data.refreshToken, firstRefreshToken);
  assert.equal(
    rotateRes.body.data.session.tokenFamilyId,
    registerRes.body.data.session.tokenFamilyId
  );

  const reuseRes = await invokeHandler(refresh, {
    body: { refreshToken: firstRefreshToken },
  });
  assert.equal(reuseRes.status, 401);

  const followUpRes = await invokeHandler(refresh, {
    body: { refreshToken: rotateRes.body.data.refreshToken },
  });
  assert.equal(followUpRes.status, 401);
});

test("restores session from HttpOnly cookie and returns unauthenticated without cookie", async () => {
  const store = createMemoryAuthStore();
  setAuthStore(store);

  const emptyRestore = await invokeHandler(restore);
  assert.equal(emptyRestore.status, 200);
  assert.equal(emptyRestore.body.data.authenticated, false);

  const registerRes = await invokeHandler(register, {
    body: {
      displayName: "Taylor Morgan",
      email: "taylor@fitnessexplorer.app",
      password: "Password123!",
    },
  });
  const cookieToken = registerRes.cookiesSet[REFRESH_COOKIE_NAME].value;

  const restoreRes = await invokeHandler(restore, {
    headers: {
      cookie: `${REFRESH_COOKIE_NAME}=${encodeURIComponent(cookieToken)}`,
    },
  });
  assert.equal(restoreRes.status, 200);
  assert.equal(restoreRes.body.data.authenticated, true);
  assert.equal(restoreRes.body.data.user.email, "taylor@fitnessexplorer.app");
  assert.ok(restoreRes.body.data.accessToken);
  assert.notEqual(restoreRes.cookiesSet[REFRESH_COOKIE_NAME].value, cookieToken);
});

test("persists and reloads user saved favorites, plans, goals, and profile via controllers", async () => {
  const store = createMemoryAuthStore();
  setAuthStore(store);

  const registerRes = await invokeHandler(register, {
    body: {
      displayName: "Sam Rivera",
      email: "sam@fitnessexplorer.app",
      password: "Password123!",
    },
  });
  const userId = registerRes.body.data.user.id;
  const user = await store.findUserById(userId);
  const session = await store.findSessionById(registerRes.body.data.session.id);
  const auth = { userId, sessionId: session.id, user, session };

  const initialGet = await invokeHandler(getUserState, { method: "GET", auth });
  assert.equal(initialGet.status, 200);
  assert.equal(initialGet.body.data.state, null);

  const saveRes = await invokeHandler(saveUserState, {
    method: "PUT",
    auth,
    body: {
      favorites: [{ id: "demo-001", name: "push-up" }],
      recentExercises: [{ id: "demo-001", name: "push-up" }],
      workout: {
        goals: { weekly: 5, monthly: 20 },
        plans: [{ id: "plan-1", name: "Upper Body", exercises: [{ id: "demo-001", name: "push-up" }] }],
      },
    },
  });
  assert.equal(saveRes.status, 200);
  assert.equal(saveRes.body.data.user.weeklyWorkoutGoal, 5);
  assert.equal(saveRes.body.data.user.monthlyWorkoutGoal, 20);

  const reloaded = await invokeHandler(getUserState, { method: "GET", auth });
  assert.equal(reloaded.status, 200);
  assert.equal(reloaded.body.data.state.favorites.length, 1);
  assert.equal(reloaded.body.data.state.workout.plans.length, 1);
  assert.equal(reloaded.body.data.state.workout.goals.weekly, 5);

  const saveWithProfile = await invokeHandler(saveUserState, {
    method: "PUT",
    auth,
    body: {
      profile: {
        firstName: "Sam",
        lastName: "Rivera",
        handle: "@samrivera",
        phone: "+1 555 019 3344",
        location: "Austin, TX",
        weightKg: 78.5,
        restingHeartRate: 58,
        units: "metric",
      },
    },
  });
  assert.equal(saveWithProfile.status, 200);
  assert.equal(saveWithProfile.body.data.state.profile.location, "Austin, TX");
  assert.equal(saveWithProfile.body.data.state.profile.weightKg, 78.5);
  assert.equal(saveWithProfile.body.data.state.profile.restingHeartRate, 58);
  assert.equal(saveWithProfile.body.data.profileSchema.tableName, "user_profiles");
  assert.equal(registerRes.body.data.profileSchema.tableName, "user_profiles");

  const profileGet = await invokeHandler(profile, { method: "GET", auth });
  assert.equal(profileGet.status, 200);
  assert.equal(profileGet.body.data.user.displayName, "Sam Rivera");

  const profilePatch = await invokeHandler(profile, {
    method: "PATCH",
    auth,
    body: { displayName: "Samantha Rivera", email: "samantha@fitnessexplorer.app" },
  });
  assert.equal(profilePatch.status, 200);
  assert.equal(profilePatch.body.data.user.displayName, "Samantha Rivera");
  assert.equal(profilePatch.body.data.user.email, "samantha@fitnessexplorer.app");

  const wrongPwRes = await invokeHandler(changePassword, {
    auth,
    body: { currentPassword: "WrongPassword!", newPassword: "NewPassword456!" },
  });
  assert.equal(wrongPwRes.status, 401);

  const changePwRes = await invokeHandler(changePassword, {
    auth,
    body: { currentPassword: "Password123!", newPassword: "NewPassword456!" },
  });
  assert.equal(changePwRes.status, 200);

  const loginNewPw = await invokeHandler(login, {
    body: { email: "samantha@fitnessexplorer.app", password: "NewPassword456!" },
  });
  assert.equal(loginNewPw.status, 200);

  const deleteRes = await invokeHandler(profileDelete, { method: "DELETE", auth });
  assert.equal(deleteRes.status, 200);
  assert.equal(deleteRes.body.data.deletedUserId, userId);
  assert.equal(await store.findUserById(userId), null);
});

test("manages favorites via favoriteController and workout plans/draft via workoutController", async () => {
  const favoritesByUser = new Map();
  const workoutsByUser = new Map();

  setFavoriteStore({
    listFavorites: async (userId) => favoritesByUser.get(userId) || [],
    addFavorite: async (userId, item) => {
      const list = [...(favoritesByUser.get(userId) || []), item];
      favoritesByUser.set(userId, list);
      return { favorite: item, favorites: list };
    },
    removeFavorite: async (userId, targetId) => {
      const prev = favoritesByUser.get(userId) || [];
      const next = prev.filter((item) => String(item.id) !== String(targetId));
      favoritesByUser.set(userId, next);
      return { removed: next.length !== prev.length, favorites: next };
    },
  });

  setWorkoutStore({
    getWorkoutOverview: async (userId) =>
      workoutsByUser.get(userId) || { plans: [], settings: { name: "My training session", goalMinutes: 45 } },
    updateDraft: async (userId, fields) => {
      const current = workoutsByUser.get(userId) || { plans: [], settings: {} };
      const next = { ...current, settings: { name: fields.name, goalMinutes: fields.goalMinutes } };
      workoutsByUser.set(userId, next);
      return { draft: next.settings, workout: next };
    },
    createPlan: async (userId, fields) => {
      const current = workoutsByUser.get(userId) || { plans: [], settings: {} };
      const plan = { id: "plan-100", ...fields };
      const plans = [plan, ...current.plans];
      workoutsByUser.set(userId, { ...current, plans });
      return { plan, plans };
    },
    updatePlan: async (userId, planId, fields) => {
      const current = workoutsByUser.get(userId) || { plans: [], settings: {} };
      const idx = current.plans.findIndex((p) => p.id === planId);
      if (idx < 0) return null;
      const updated = { ...current.plans[idx], ...fields };
      const plans = [...current.plans];
      plans[idx] = updated;
      workoutsByUser.set(userId, { ...current, plans });
      return { plan: updated, plans };
    },
    deletePlan: async (userId, planId) => {
      const current = workoutsByUser.get(userId) || { plans: [], settings: {} };
      const plans = current.plans.filter((p) => p.id !== planId);
      const deleted = plans.length !== current.plans.length;
      workoutsByUser.set(userId, { ...current, plans });
      return { deleted, plans };
    },
  });

  const auth = { userId: 99 };

  const addFavRes = await invokeHandler(addFavorite, {
    method: "POST",
    auth,
    body: { id: "demo-001", name: "Push-Up", source: "mock" },
  });
  assert.equal(addFavRes.status, 201);
  assert.equal(addFavRes.body.data.favorites.length, 1);

  const listFavRes = await invokeHandler(getFavorites, { method: "GET", auth });
  assert.equal(listFavRes.status, 200);
  assert.equal(listFavRes.body.count, 1);

  const removeFavRes = await invokeHandler(removeFavorite, {
    method: "DELETE",
    auth,
    params: { id: "demo-001" },
  });
  assert.equal(removeFavRes.status, 200);
  assert.equal(removeFavRes.body.data.favorites.length, 0);

  const createPlanRes = await invokeHandler(createWorkoutPlan, {
    method: "POST",
    auth,
    body: { name: "Push Day", description: "Chest and shoulders" },
  });
  assert.equal(createPlanRes.status, 201);
  assert.equal(createPlanRes.body.data.plan.name, "Push Day");

  const updatePlanRes = await invokeHandler(updateWorkoutPlan, {
    method: "PUT",
    auth,
    params: { id: "plan-100" },
    body: { name: "Heavy Push Day", description: "Updated" },
  });
  assert.equal(updatePlanRes.status, 200);
  assert.equal(updatePlanRes.body.data.plan.name, "Heavy Push Day");

  const draftRes = await invokeHandler(updateWorkoutDraft, {
    method: "PUT",
    auth,
    body: { name: "Morning Conditioning", goalMinutes: 60 },
  });
  assert.equal(draftRes.status, 200);
  assert.equal(draftRes.body.data.draft.goalMinutes, 60);

  const overviewRes = await invokeHandler(getWorkouts, { method: "GET", auth });
  assert.equal(overviewRes.status, 200);
  assert.equal(overviewRes.body.data.plans.length, 1);

  const deletePlanRes = await invokeHandler(deleteWorkoutPlan, {
    method: "DELETE",
    auth,
    params: { id: "plan-100" },
  });
  assert.equal(deletePlanRes.status, 200);
  assert.equal(deletePlanRes.body.data.plans.length, 0);

  setFavoriteStore(null);
  setWorkoutStore(null);
});

test("keeps backend/services focused strictly on imageManifestService.js", () => {
  const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
  const serviceFiles = fs.readdirSync(path.resolve(scriptsDir, "../services")).sort();
  assert.deepEqual(serviceFiles, ["imageManifestService.js"]);
});

test("enforces bearer auth checks via requireAuth middleware", async () => {
  const store = createMemoryAuthStore();
  setAuthStore(store);

  const registerRes = await invokeHandler(register, {
    body: {
      displayName: "Morgan Lee",
      email: "morgan@fitnessexplorer.app",
      password: "Password123!",
    },
  });
  const token = registerRes.body.data.accessToken;
  const sessionId = registerRes.body.data.session.id;

  const missingHeader = await invokeHandler(requireAuth, { headers: {} });
  assert.equal(missingHeader.status, 401);

  const validAuth = await invokeHandler(requireAuth, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(validAuth.nextCalled, true);
  assert.equal(validAuth.req.auth.userId, registerRes.body.data.user.id);

  await store.revokeSessionById(sessionId, registerRes.body.data.user.id);
  const revokedAuth = await invokeHandler(requireAuth, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(revokedAuth.status, 401);

  setAuthStore(null);
});

test("createSqlAuthStore, createFavoriteStore, and createWorkoutStore interact cleanly with Sequelize models", async () => {
  const userRow = {
    id: 12,
    email: "sql@fitnessexplorer.app",
    display_name: "SQL Athlete",
    weekly_workout_goal: 3,
    monthly_workout_goal: 12,
    is_active: true,
    update: async (updates) => Object.assign(userRow, updates),
  };
  const favoritesRows = [];
  const planRows = [];
  let draftRow = null;
  let profileRow = null;

  const mockFavoriteModel = {
    findAll: async () => [...favoritesRows],
    findOrCreate: async ({ where, defaults }) => {
      const existing = favoritesRows.find(
        (r) => r.source === where.source && r.source_exercise_id === where.source_exercise_id
      );
      if (existing) return [existing, false];
      const created = { id: favoritesRows.length + 1, ...defaults, update: async () => {} };
      favoritesRows.push(created);
      return [created, true];
    },
    destroy: async () => {
      favoritesRows.length = 0;
      return 1;
    },
    bulkCreate: async (rows) => {
      for (const row of rows) {
        favoritesRows.push({ id: favoritesRows.length + 1, ...row });
      }
    },
  };

  const mockWorkoutPlanModel = {
    findAll: async () => [...planRows],
    findOne: async ({ where }) => planRows.find((p) => p.id === where.id) || null,
    create: async (values) => {
      const row = { ...values, created_at: "2026-06-01T00:00:00.000Z", updated_at: "2026-06-01T00:00:00.000Z" };
      planRows.push(row);
      return row;
    },
    update: async (values, { where }) => {
      const target = planRows.find((p) => p.id === where.id);
      if (!target) return [0];
      Object.assign(target, values);
      return [1];
    },
    destroy: async ({ where }) => {
      const idx = planRows.findIndex((p) => p.id === where.id);
      if (idx < 0) return 0;
      planRows.splice(idx, 1);
      return 1;
    },
  };

  const mockWorkoutDraftModel = {
    findByPk: async () => draftRow,
    upsert: async (values) => {
      draftRow = { ...values };
      return [draftRow, true];
    },
  };

  const favStore = createFavoriteStore(mockFavoriteModel);
  const addedFav = await favStore.addFavorite(12, { id: "demo-001", name: "Push-Up", source: "mock" });
  assert.equal(addedFav.favorites.length, 1);
  assert.equal(addedFav.favorite.source, "mock");

  const woStore = createWorkoutStore({
    WorkoutPlanModel: mockWorkoutPlanModel,
    WorkoutDraftModel: mockWorkoutDraftModel,
    UserModel: { findByPk: async () => userRow },
  });
  const createdPlan = await woStore.createPlan(12, { name: "Legs", description: "Squats", exercises: [] });
  assert.equal(createdPlan.plans.length, 1);
  assert.equal(createdPlan.plan.name, "Legs");

  const sqlAuthStore = createSqlAuthStore({
    UserModel: {
      findByPk: async () => userRow,
      findByEmail: async () => userRow,
      sequelize: { transaction: async (fn) => fn({}) },
    },
    UserProfileModel: {
      findByPk: async () => profileRow,
      upsert: async (values) => {
        profileRow = { ...values };
      },
    },
    AuthSessionModel: {},
    FavoriteModel: mockFavoriteModel,
    WorkoutPlanModel: mockWorkoutPlanModel,
    WorkoutDraftModel: mockWorkoutDraftModel,
  });

  const saved = await sqlAuthStore.saveUserState(12, {
    favorites: [{ id: "demo-002", name: "Plank", source: "mock" }],
    profile: { firstName: "SQL", location: "Austin, TX", units: "metric" },
    workout: {
      goals: { weekly: 4, monthly: 16 },
      settings: { name: "Core Focus", goalMinutes: 50 },
      plans: [{ id: "plan-sql-1", name: "Core Plan", description: "Abs" }],
    },
  });
  assert.equal(saved.user.weekly_workout_goal, 4);
  assert.equal(profileRow.location, "Austin, TX");

  const loaded = await sqlAuthStore.getUserState(12);
  assert.equal(loaded.favorites.length, 1);
  assert.equal(loaded.favorites[0].name, "Plank");
  assert.equal(loaded.workout.plans.length, 1);
  assert.equal(loaded.workout.settings.goalMinutes, 50);

  const uniqueViolation = Object.assign(new Error("Duplicate entry"), {
    name: "SequelizeUniqueConstraintError",
    parent: { code: "ER_DUP_ENTRY" },
  });
  assert.equal(isUniqueConstraintError(uniqueViolation), true);
});

test("supports forgot-password code issuance, attempt lockout, reset, and session revocation", async () => {
  const store = createMemoryAuthStore();
  setAuthStore(store);

  const regRes = await invokeHandler(register, {
    body: {
      displayName: "Casey Blake",
      email: "casey@fitnessexplorer.app",
      password: "OldPassword123!",
    },
  });
  assert.equal(regRes.status, 201);
  const oldRefreshToken = regRes.body.data.refreshToken;

  const unknownRes = await invokeHandler(forgotPassword, {
    body: { email: "nobody@fitnessexplorer.app" },
  });
  assert.equal(unknownRes.status, 200);
  assert.equal(unknownRes.body.data.previewResetCode, undefined);

  const forgotRes = await invokeHandler(forgotPassword, {
    body: { email: "casey@fitnessexplorer.app" },
  });
  assert.equal(forgotRes.status, 200);
  assert.match(forgotRes.body.data.previewResetCode, /^\d{6}$/);

  for (let i = 0; i < 5; i += 1) {
    const wrongCodeRes = await invokeHandler(resetPassword, {
      body: {
        email: "casey@fitnessexplorer.app",
        code: "000000",
        newPassword: "NewPassword456!",
      },
    });
    assert.equal(wrongCodeRes.status, 400);
  }

  const lockedRes = await invokeHandler(resetPassword, {
    body: {
      email: "casey@fitnessexplorer.app",
      code: forgotRes.body.data.previewResetCode,
      newPassword: "NewPassword456!",
    },
  });
  assert.equal(lockedRes.status, 400);

  const secondForgotRes = await invokeHandler(forgotPassword, {
    body: { email: "casey@fitnessexplorer.app" },
  });
  assert.equal(secondForgotRes.status, 200);
  const validCode = secondForgotRes.body.data.previewResetCode;

  const resetOkRes = await invokeHandler(resetPassword, {
    body: {
      email: "casey@fitnessexplorer.app",
      code: validCode,
      newPassword: "NewPassword456!",
    },
  });
  assert.equal(resetOkRes.status, 200);

  const replayRes = await invokeHandler(resetPassword, {
    body: {
      email: "casey@fitnessexplorer.app",
      code: validCode,
      newPassword: "AnotherPassword789!",
    },
  });
  assert.equal(replayRes.status, 400);

  const revokedRefreshRes = await invokeHandler(refresh, {
    body: { refreshToken: oldRefreshToken },
  });
  assert.equal(revokedRefreshRes.status, 401);

  const oldLoginRes = await invokeHandler(login, {
    body: { email: "casey@fitnessexplorer.app", password: "OldPassword123!" },
  });
  assert.equal(oldLoginRes.status, 401);

  const newLoginRes = await invokeHandler(login, {
    body: { email: "casey@fitnessexplorer.app", password: "NewPassword456!" },
  });
  assert.equal(newLoginRes.status, 200);

  setAuthStore(null);
});


