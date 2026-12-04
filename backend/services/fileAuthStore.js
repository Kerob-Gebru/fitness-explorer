// /**
//  * fileAuthStore.js
//  *
//  * File-backed implementation of the auth store interface. Persists users and
//  * auth_sessions to backend/data/auth-db.json using atomic write-then-rename
//  * and a serialized write chain so concurrent requests cannot corrupt the file.
//  * Intended for local development; swap for a database-backed store in
//  * production.
//  */
// import crypto from "node:crypto";
// import fsPromises from "node:fs/promises";
// import path from "node:path";
// import { fileURLToPath } from "node:url";
// import {
//   buildAuthSessionRow,
//   buildUserProfileRow,
//   mapProfileRowToClient,
// } from "../models/User.js";
// import { extractValidGoalUpdates } from "../utils/authHelpers.js";

// const currentFile = fileURLToPath(import.meta.url);
// const currentDirectory = path.dirname(currentFile);
// const dataDirectory = path.resolve(currentDirectory, "../data");
// const storePath = path.resolve(dataDirectory, "auth-db.json");

// let writeChain = Promise.resolve();

// const createEmptyStore = () => ({
//   nextUserId: 1,
//   users: [],
//   auth_sessions: [],
//   user_profiles: [],
//   user_states: {},
//   password_resets: [],
// });

// const readStore = async () => {
//   try {
//     const raw = await fsPromises.readFile(storePath, "utf8");
//     const parsed = JSON.parse(raw);
//     return {
//       nextUserId: Number(parsed?.nextUserId) || 1,
//       users: Array.isArray(parsed?.users) ? parsed.users : [],
//       auth_sessions: Array.isArray(parsed?.auth_sessions) ? parsed.auth_sessions : [],
//       user_profiles: Array.isArray(parsed?.user_profiles) ? parsed.user_profiles : [],
//       user_states:
//         parsed?.user_states && typeof parsed.user_states === "object" && !Array.isArray(parsed.user_states)
//           ? parsed.user_states
//           : {},
//       password_resets: Array.isArray(parsed?.password_resets) ? parsed.password_resets : [],
//     };
//   } catch (error) {
//     if (error.code !== "ENOENT") {
//       console.error("Failed to read auth store:", error.message);
//     }
//     return createEmptyStore();
//   }
// };

// const writeStore = async (data) => {
//   await fsPromises.mkdir(dataDirectory, { recursive: true });
//   const tempPath = `${storePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
//   await fsPromises.writeFile(tempPath, JSON.stringify(data, null, 2), "utf8");
//   await fsPromises.rename(tempPath, storePath);
// };

// const runSerialized = (task) => {
//   const next = writeChain.then(task, task);
//   writeChain = next.catch(() => {});
//   return next;
// };

// export const findUserByEmail = async (email) => {
//   const store = await readStore();
//   return store.users.find((u) => u.email === email) || null;
// };

// export const findUserById = async (id) => {
//   const store = await readStore();
//   return store.users.find((u) => Number(u.id) === Number(id)) || null;
// };

// export const createUser = async ({ email, displayName, passwordHash }) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     if (store.users.some((u) => u.email === email)) {
//       const conflict = new Error("An account with this email already exists.");
//       conflict.code = "EMAIL_CONFLICT";
//       throw conflict;
//     }

//     const now = new Date().toISOString();
//     const user = {
//       id: store.nextUserId,
//       email,
//       display_name: displayName,
//       avatar_url: null,
//       password_hash: passwordHash,
//       weekly_workout_goal: 3,
//       monthly_workout_goal: 12,
//       is_active: true,
//       created_at: now,
//       updated_at: now,
//     };
//     store.nextUserId += 1;
//     store.users.push(user);
//     await writeStore(store);
//     return user;
//   });

// export const updateUserProfile = async (userId, { displayName, email, avatarUrl } = {}) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const user = store.users.find((u) => Number(u.id) === Number(userId));
//     if (!user) return null;

//     if (typeof email === "string" && email && email !== user.email) {
//       if (store.users.some((u) => u.email === email && Number(u.id) !== Number(userId))) {
//         const conflict = new Error("An account with this email already exists.");
//         conflict.code = "EMAIL_CONFLICT";
//         throw conflict;
//       }
//       user.email = email;
//     }

//     if (typeof displayName === "string" && displayName) {
//       user.display_name = displayName;
//     }
//     if (avatarUrl !== undefined) {
//       user.avatar_url = avatarUrl || null;
//       const profileIndex = store.user_profiles.findIndex(
//         (p) => Number(p.user_id) === Number(userId)
//       );
//       if (profileIndex >= 0) {
//         store.user_profiles[profileIndex].avatar_url = avatarUrl || null;
//         store.user_profiles[profileIndex].updated_at = new Date().toISOString();
//       }
//     }
//     user.updated_at = new Date().toISOString();

//     await writeStore(store);
//     return user;
//   });

// export const updateUserPassword = async (userId, passwordHash) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const user = store.users.find((u) => Number(u.id) === Number(userId));
//     if (!user) return null;
//     user.password_hash = passwordHash;
//     user.updated_at = new Date().toISOString();
//     await writeStore(store);
//     return user;
//   });

// export const createSession = async ({
//   id = crypto.randomUUID(),
//   userId,
//   refreshTokenHash,
//   expiresAt,
//   tokenFamilyId = crypto.randomUUID(),
// }) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     if (store.auth_sessions.some((s) => s.refresh_token_hash === refreshTokenHash)) {
//       const conflict = new Error("Duplicate refresh token hash.");
//       conflict.code = "TOKEN_CONFLICT";
//       throw conflict;
//     }

//     const now = new Date();
//     const row = buildAuthSessionRow({
//       id,
//       user_id: userId,
//       refresh_token_hash: refreshTokenHash,
//       expires_at: expiresAt,
//       revoked_at: null,
//       last_used_at: now,
//       token_family_id: tokenFamilyId,
//       replaced_by_session_id: null,
//       now,
//     });

//     store.auth_sessions.push(row);
//     await writeStore(store);
//     return row;
//   });

// export const findSessionById = async (sessionId) => {
//   const store = await readStore();
//   return store.auth_sessions.find((s) => s.id === sessionId) || null;
// };

// export const findSessionByRefreshHash = async (refreshTokenHash) => {
//   const store = await readStore();
//   return store.auth_sessions.find((s) => s.refresh_token_hash === refreshTokenHash) || null;
// };

// export const rotateSession = async ({
//   oldSessionId,
//   newSessionId,
//   newRefreshTokenHash,
//   newExpiresAt,
// }) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const existing = store.auth_sessions.find((s) => s.id === oldSessionId);
//     if (!existing) return null;

//     const now = new Date();
//     const isoNow = now.toISOString();
//     existing.revoked_at = isoNow;
//     existing.last_used_at = isoNow;
//     existing.replaced_by_session_id = newSessionId;
//     existing.updated_at = isoNow;

//     const nextRow = buildAuthSessionRow({
//       id: newSessionId,
//       user_id: existing.user_id,
//       refresh_token_hash: newRefreshTokenHash,
//       expires_at: newExpiresAt,
//       revoked_at: null,
//       last_used_at: now,
//       token_family_id: existing.token_family_id,
//       replaced_by_session_id: null,
//       now,
//     });

//     store.auth_sessions.push(nextRow);
//     await writeStore(store);
//     return nextRow;
//   });

// export const revokeSessionById = async (sessionId, userId = null) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const target = store.auth_sessions.find(
//       (s) => s.id === sessionId && (userId === null || Number(s.user_id) === Number(userId))
//     );
//     if (!target) return false;

//     if (!target.revoked_at) {
//       const now = new Date().toISOString();
//       target.revoked_at = now;
//       target.updated_at = now;
//       await writeStore(store);
//     }
//     return true;
//   });

// export const revokeFamily = async (userId, tokenFamilyId) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const now = new Date().toISOString();
//     let changed = 0;

//     for (const session of store.auth_sessions) {
//       if (
//         !session.revoked_at &&
//         Number(session.user_id) === Number(userId) &&
//         session.token_family_id === tokenFamilyId
//       ) {
//         session.revoked_at = now;
//         session.updated_at = now;
//         changed += 1;
//       }
//     }

//     if (changed > 0) {
//       await writeStore(store);
//     }
//     return changed;
//   });

// export const revokeAllSessionsForUser = async (userId) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const now = new Date().toISOString();
//     let changed = 0;

//     for (const session of store.auth_sessions) {
//       if (!session.revoked_at && Number(session.user_id) === Number(userId)) {
//         session.revoked_at = now;
//         session.updated_at = now;
//         changed += 1;
//       }
//     }

//     if (changed > 0) {
//       await writeStore(store);
//     }
//     return changed;
//   });

// export const createPasswordReset = async ({
//   id = crypto.randomUUID(),
//   userId,
//   email,
//   codeHash,
//   expiresAt,
// }) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const nowMs = Date.now();
//     const isoNow = new Date(nowMs).toISOString();
//     const staleCutoffMs = nowMs - 24 * 60 * 60 * 1000;

//     store.password_resets = store.password_resets
//       .filter((entry) => new Date(entry.expires_at).getTime() > staleCutoffMs)
//       .map((entry) =>
//         !entry.used_at && (Number(entry.user_id) === Number(userId) || entry.email === email)
//           ? { ...entry, used_at: isoNow, updated_at: isoNow }
//           : entry
//       );

//     const record = {
//       id: String(id),
//       user_id: Number(userId),
//       email: String(email),
//       code_hash: String(codeHash),
//       expires_at: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt),
//       used_at: null,
//       attempts: 0,
//       created_at: isoNow,
//       updated_at: isoNow,
//     };

//     store.password_resets.push(record);
//     await writeStore(store);
//     return record;
//   });

// export const findActivePasswordResetByEmail = async (email) => {
//   const store = await readStore();
//   const nowMs = Date.now();
//   return (
//     [...store.password_resets]
//       .reverse()
//       .find(
//         (entry) =>
//           entry.email === email &&
//           !entry.used_at &&
//           new Date(entry.expires_at).getTime() > nowMs
//       ) || null
//   );
// };

// export const recordPasswordResetFailure = async (resetId, maxAttempts = 5) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const target = store.password_resets.find((entry) => entry.id === resetId);
//     if (!target) return null;

//     const now = new Date().toISOString();
//     target.attempts = Number(target.attempts || 0) + 1;
//     if (target.attempts >= maxAttempts && !target.used_at) {
//       target.used_at = now;
//     }
//     target.updated_at = now;
//     await writeStore(store);
//     return target;
//   });

// export const consumePasswordReset = async (resetId) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const target = store.password_resets.find((entry) => entry.id === resetId);
//     if (!target) return false;

//     const now = new Date().toISOString();
//     target.used_at = now;
//     target.updated_at = now;
//     await writeStore(store);
//     return true;
//   });

// export const deleteUser = async (userId) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const numericId = Number(userId);
//     const prevCount = store.users.length;
//     store.users = store.users.filter((u) => Number(u.id) !== numericId);
//     store.auth_sessions = store.auth_sessions.filter((s) => Number(s.user_id) !== numericId);
//     store.user_profiles = store.user_profiles.filter((p) => Number(p.user_id) !== numericId);
//     store.password_resets = store.password_resets.filter((r) => Number(r.user_id) !== numericId);
//     delete store.user_states[String(userId)];
//     if (store.users.length !== prevCount) {
//       await writeStore(store);
//       return true;
//     }
//     return false;
//   });

// export const getUserState = async (userId) => {
//   const store = await readStore();
//   const stateRecord = store.user_states[String(userId)] || null;
//   const profileRow =
//     store.user_profiles.find((p) => Number(p.user_id) === Number(userId)) || null;

//   if (!stateRecord && !profileRow) return null;
//   if (!stateRecord && profileRow) {
//     return {
//       favorites: [],
//       recentExercises: [],
//       profile: mapProfileRowToClient(profileRow),
//       workout: {},
//       updatedAt: profileRow.updated_at || null,
//     };
//   }

//   return {
//     ...stateRecord,
//     profile: profileRow ? mapProfileRowToClient(profileRow) : stateRecord.profile,
//   };
// };

// export const saveUserState = async (userId, nextState) =>
//   runSerialized(async () => {
//     const store = await readStore();
//     const isoNow = new Date().toISOString();
//     const key = String(userId);

//     const existingProfileIndex = store.user_profiles.findIndex(
//       (p) => Number(p.user_id) === Number(userId)
//     );
//     const existingProfile =
//       existingProfileIndex >= 0 ? store.user_profiles[existingProfileIndex] : null;
//     const profileRow = buildUserProfileRow({
//       user_id: userId,
//       created_at: existingProfile?.created_at || isoNow,
//       now: isoNow,
//       ...(nextState?.profile || {}),
//     });

//     if (existingProfileIndex >= 0) {
//       store.user_profiles[existingProfileIndex] = profileRow;
//     } else {
//       store.user_profiles.push(profileRow);
//     }

//     const record = {
//       ...nextState,
//       profile: mapProfileRowToClient(profileRow),
//       updatedAt: isoNow,
//     };
//     store.user_states[key] = record;

//     const user = store.users.find((u) => Number(u.id) === Number(userId));
//     if (user) {
//       const goalUpdates = extractValidGoalUpdates(nextState?.workout?.goals);
//       if (Object.keys(goalUpdates).length > 0) {
//         Object.assign(user, goalUpdates);
//         user.updated_at = isoNow;
//       }
//     }

//     await writeStore(store);
//     return { record, user: user || null };
//   });
