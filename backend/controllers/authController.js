
import crypto from "node:crypto";
import {
  requireAuth as authMiddleware,
  setAuthMiddlewareStore,
} from "../middleware/authMiddleware.js";
import {
  AUTH_SESSION_TABLE_METADATA,
  AuthSession,
  USER_PROFILE_TABLE_METADATA,
  User,
  UserProfile,
  buildUserProfileRow,
  mapProfileRowToClient,
  sanitizeProfilePayload,
} from "../models/User.js";
import {
  isEmailDeliveryConfigured,
  sendPasswordResetEmail,
} from "../services/emailService.js";
import {
  consumePasswordReset as consumeFilePasswordReset,
  createPasswordReset as createFilePasswordReset,
  createSession as createFileSession,
  createUser as createFileUser,
  deleteUser as deleteFileUser,
  findActivePasswordResetByEmail as findFilePasswordResetByEmail,
  findSessionById as findFileSessionById,
  findSessionByRefreshHash as findFileSessionByRefreshHash,
  findUserByEmail as findFileUserByEmail,
  findUserById as findFileUserById,
  getUserState as getFileUserState,
  recordPasswordResetFailure as recordFilePasswordResetFailure,
  revokeAllSessionsForUser as revokeFileAllSessionsForUser,
  revokeFamily as revokeFileFamily,
  revokeSessionById as revokeFileSessionById,
  rotateSession as rotateFileSession,
  saveUserState as saveFileUserState,
  updateUserPassword as updateFileUserPassword,
  updateUserProfile as updateFileUserProfile,
} from "../services/fileAuthStore.js";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_COOKIE_NAME,
  REFRESH_TOKEN_TTL_MS,
  RESET_CODE_TTL_MS,
  RESET_MAX_ATTEMPTS,
  extractBearerToken,
  extractValidGoalUpdates,
  generatePasswordResetCode,
  generateRefreshToken,
  hashPassword,
  hashPasswordResetCode,
  hashRefreshToken,
  isDatabaseUnavailableError,
  isUniqueConstraintError,
  normalizeEmail,
  normalizeResetCode,
  parseAccountUpdateFields,
  parseCookies,
  sanitizeSession,
  sanitizeUser,
  signAccessToken,
  validateDisplayName,
  validatePassword,
  verifyAccessToken,
  verifyPassword,
  verifyPasswordResetCode,
} from "../utils/authHelpers.js";
import {
  cleanupPreviousLocalUpload,
  removeUploadedFile,
  validateUploadedImage,
} from "../utils/fileHelpers.js";
import { sanitizeFavorites } from "./favoriteController.js";
import { sanitizeWorkoutState } from "./workoutController.js";

const fileBackedAuthStore = {
  findUserByEmail: findFileUserByEmail,
  findUserById: findFileUserById,
  createUser: createFileUser,
  updateUserProfile: updateFileUserProfile,
  updateUserPassword: updateFileUserPassword,
  deleteUser: deleteFileUser,
  createSession: createFileSession,
  findSessionById: findFileSessionById,
  findSessionByRefreshHash: findFileSessionByRefreshHash,
  rotateSession: rotateFileSession,
  revokeSessionById: revokeFileSessionById,
  revokeFamily: revokeFileFamily,
  revokeAllSessionsForUser: revokeFileAllSessionsForUser,
  createPasswordReset: createFilePasswordReset,
  findActivePasswordResetByEmail: findFilePasswordResetByEmail,
  recordPasswordResetFailure: recordFilePasswordResetFailure,
  consumePasswordReset: consumeFilePasswordReset,
  getUserState: getFileUserState,
  saveUserState: saveFileUserState,
};

const withSqlFallback = async (sqlOperation, fallbackOperation) => {
  try {
    return await sqlOperation();
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return fallbackOperation();
    }
    throw error;
  }
};

export const createSqlWithFileFallbackStore = ({
  UserModel,
  UserProfileModel = null,
  AuthSessionModel,
  fallbackStore = fileBackedAuthStore,
} = {}) =>
  UserModel && AuthSessionModel
    ? {
        findUserByEmail: (email) =>
          withSqlFallback(
            () => UserModel.findByEmail(email),
            () => fallbackStore.findUserByEmail(email)
          ),
        findUserById: (id) =>
          withSqlFallback(
            () => UserModel.findByPk(id),
            () => fallbackStore.findUserById(id)
          ),
        createUser: ({ email, displayName, passwordHash }) =>
          withSqlFallback(
            () =>
              UserModel.create({
                email,
                display_name: displayName,
                password_hash: passwordHash,
              }),
            () => fallbackStore.createUser({ email, displayName, passwordHash })
          ),
        updateUserProfile: (userId, fields) =>
          withSqlFallback(
            () => UserModel.updateAccountProfile(userId, fields),
            () => fallbackStore.updateUserProfile(userId, fields)
          ),
        updateUserPassword: (userId, passwordHash) =>
          withSqlFallback(
            () => UserModel.updatePasswordHash(userId, passwordHash),
            () => fallbackStore.updateUserPassword(userId, passwordHash)
          ),
        deleteUser: async (userId) => {
          let deletedInSql = false;
          try {
            if (UserProfileModel) {
              await UserProfileModel.destroy({ where: { user_id: userId } }).catch((err) => {
                if (!isDatabaseUnavailableError(err)) throw err;
              });
            }
            if (UserModel.sequelize) {
              await UserModel.sequelize.transaction(async (transaction) => {
                await AuthSessionModel.destroy({ where: { user_id: userId }, transaction });
                const affected = await UserModel.destroy({ where: { id: userId }, transaction });
                deletedInSql = affected > 0;
              });
            } else {
              await AuthSessionModel.destroy({ where: { user_id: userId } });
              const affected = await UserModel.destroy({ where: { id: userId } });
              deletedInSql = affected > 0;
            }
          } catch (error) {
            if (!isDatabaseUnavailableError(error)) {
              throw error;
            }
          }
          const deletedInFile = await fallbackStore.deleteUser(userId).catch(() => false);
          return deletedInSql || deletedInFile;
        },
        createSession: (payload) =>
          withSqlFallback(
            () => AuthSessionModel.createForUser(payload),
            () => fallbackStore.createSession(payload)
          ),
        findSessionById: (sessionId) =>
          withSqlFallback(
            () => AuthSessionModel.findByPk(sessionId),
            () => fallbackStore.findSessionById(sessionId)
          ),
        findSessionByRefreshHash: (hash) =>
          withSqlFallback(
            () => AuthSessionModel.findByRefreshHash(hash),
            () => fallbackStore.findSessionByRefreshHash(hash)
          ),
        rotateSession: (payload) =>
          withSqlFallback(
            () => AuthSessionModel.rotateToken(payload),
            () => fallbackStore.rotateSession(payload)
          ),
        revokeSessionById: (sessionId, userId = null) =>
          withSqlFallback(
            () => AuthSessionModel.revokeById(sessionId, userId),
            () => fallbackStore.revokeSessionById(sessionId, userId)
          ),
        revokeFamily: (userId, tokenFamilyId) =>
          withSqlFallback(
            () => AuthSessionModel.revokeFamily(userId, tokenFamilyId),
            () => fallbackStore.revokeFamily(userId, tokenFamilyId)
          ),
        revokeAllSessionsForUser: (userId) =>
          withSqlFallback(
            () => AuthSessionModel.revokeAllForUser(userId),
            () => fallbackStore.revokeAllSessionsForUser(userId)
          ),
        createPasswordReset: (payload) => fallbackStore.createPasswordReset(payload),
        findActivePasswordResetByEmail: (email) =>
          fallbackStore.findActivePasswordResetByEmail(email),
        recordPasswordResetFailure: (resetId, maxAttempts) =>
          fallbackStore.recordPasswordResetFailure(resetId, maxAttempts),
        consumePasswordReset: (resetId) => fallbackStore.consumePasswordReset(resetId),
        getUserState: async (userId) => {
          const fileRecord = await fallbackStore.getUserState(userId);
          if (UserProfileModel) {
            try {
              const dbProfile = await UserProfileModel.findByPk(userId);
              if (dbProfile) {
                return {
                  ...(fileRecord || { favorites: [], recentExercises: [], workout: {} }),
                  profile: mapProfileRowToClient(dbProfile),
                  updatedAt: fileRecord?.updatedAt || dbProfile.updated_at || null,
                };
              }
            } catch {
              // Fallback silently to fileAuthStore when SQL DB is unavailable.
            }
          }
          return fileRecord;
        },
        saveUserState: async (userId, nextState) => {
          const result = await fallbackStore.saveUserState(userId, nextState);
          let sqlUser = null;

          if (UserProfileModel && UserModel) {
            try {
              await UserProfileModel.upsert(
                buildUserProfileRow({
                  user_id: userId,
                  ...(nextState?.profile || {}),
                })
              );

              const updates = extractValidGoalUpdates(nextState?.workout?.goals);
              if (Object.keys(updates).length > 0) {
                const user = await UserModel.findByPk(userId);
                if (user) {
                  await user.update(updates);
                  sqlUser = user;
                }
              }
            } catch {
              // Fallback silently to fileAuthStore / req.auth.user when SQL DB is unavailable.
            }
          }

          return {
            record: result.record,
            profile: result.profile,
            user: result.user || sqlUser,
          };
        },
      }
    : fallbackStore;

const defaultAuthStore = createSqlWithFileFallbackStore({
  UserModel: User,
  UserProfileModel: UserProfile,
  AuthSessionModel: AuthSession,
  fallbackStore: fileBackedAuthStore,
});

let authStore = defaultAuthStore;
setAuthMiddlewareStore(authStore);

const EXTENDED_PROFILE_FIELDS = [
  "firstName",
  "lastName",
  "phone",
  "handle",
  "location",
  "bio",
  "avatarUrl",
  "weightKg",
  "targetWeightKg",
  "heightCm",
  "restingHeartRate",
  "units",
  "latestMeasurementDate",
];

const isSecureRequest = (req) =>
  Boolean(req?.secure || req?.headers?.["x-forwarded-proto"] === "https");

const setRefreshCookie = (req, res, refreshToken) => {
  if (typeof res?.cookie !== "function") return;
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(req),
    path: "/api/auth",
    maxAge: REFRESH_TOKEN_TTL_MS,
  });
};

const clearRefreshCookie = (req, res) => {
  if (typeof res?.clearCookie !== "function") return;
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(req),
    path: "/api/auth",
  });
};

const extractRefreshToken = (req) => {
  const fromBody = typeof req?.body?.refreshToken === "string" ? req.body.refreshToken.trim() : "";
  if (fromBody) return fromBody;
  const cookies = parseCookies(req?.headers?.cookie);
  return typeof cookies[REFRESH_COOKIE_NAME] === "string" ? cookies[REFRESH_COOKIE_NAME].trim() : "";
};

const createNewSession = async (userId) => {
  const refreshToken = generateRefreshToken();
  const session = await authStore.createSession({
    id: crypto.randomUUID(),
    userId,
    refreshTokenHash: hashRefreshToken(refreshToken),
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
    tokenFamilyId: crypto.randomUUID(),
  });
  return { refreshToken, session };
};

const issueAuthPayload = (
  req,
  res,
  user,
  session,
  refreshToken,
  { status = 200, message, extra = {} } = {}
) => {
  const accessToken = signAccessToken({
    userId: user.id,
    sessionId: session.id,
    email: user.email,
  });

  setRefreshCookie(req, res, refreshToken);

  return res.status(status).json({
    success: true,
    ...(message ? { message } : {}),
    data: {
      ...extra,
      user: sanitizeUser(user),
      session: sanitizeSession(session),
      schema: AUTH_SESSION_TABLE_METADATA,
      profileSchema: USER_PROFILE_TABLE_METADATA,
      accessToken,
      refreshToken,
      expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS,
    },
  });
};

const validateRefreshSession = async (req, res, rawRefreshToken) => {
  const existing = await authStore.findSessionByRefreshHash(hashRefreshToken(rawRefreshToken));
  if (!existing) {
    clearRefreshCookie(req, res);
    return { ok: false, message: "Invalid refresh token." };
  }

  if (existing.revoked_at || existing.replaced_by_session_id) {
    await authStore.revokeFamily(existing.user_id, existing.token_family_id);
    clearRefreshCookie(req, res);
    return { ok: false, message: "Session token reuse detected. Please sign in again." };
  }

  if (new Date(existing.expires_at).getTime() <= Date.now()) {
    await authStore.revokeSessionById(existing.id, existing.user_id);
    clearRefreshCookie(req, res);
    return { ok: false, message: "Refresh token expired. Please sign in again." };
  }

  const user = await authStore.findUserById(existing.user_id);
  if (!user || !user.is_active) {
    await authStore.revokeFamily(existing.user_id, existing.token_family_id);
    clearRefreshCookie(req, res);
    return { ok: false, message: "Account unavailable." };
  }

  return { ok: true, existing, user };
};

const rotateExistingSession = async (existingSession) => {
  const nextRefreshToken = generateRefreshToken();
  const rotatedSession = await authStore.rotateSession({
    oldSessionId: existingSession.id,
    newSessionId: crypto.randomUUID(),
    newRefreshTokenHash: hashRefreshToken(nextRefreshToken),
    newExpiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
  });
  return { nextRefreshToken, rotatedSession };
};

const loadExtendedProfile = async (userId) => {
  if (UserProfile) {
    try {
      const dbProfile = await UserProfile.findByPk(userId);
      if (dbProfile) {
        return mapProfileRowToClient(dbProfile);
      }
    } catch {
      // Fallback silently to fileAuthStore when SQL DB is unavailable.
    }
  }

  const fileState = await getFileUserState(userId);
  return fileState?.profile ? sanitizeProfilePayload(fileState.profile) : sanitizeProfilePayload({});
};

const syncAvatarAcrossStores = async (
  userId,
  avatarUrl,
  prevState,
  { createIfMissing = false } = {}
) => {
  const updatedFileUser = await updateFileUserProfile(userId, { avatarUrl });
  if (prevState || createIfMissing) {
    const baseState = prevState || { favorites: [], recentExercises: [], workout: {} };
    await saveFileUserState(userId, {
      ...baseState,
      profile: { ...(baseState.profile || {}), avatarUrl },
    });
  }

  if (UserProfile) {
    try {
      const existingProfile = await UserProfile.findByPk(userId);
      if (existingProfile) {
        await existingProfile.update({ avatar_url: avatarUrl || null });
      } else if (createIfMissing) {
        await UserProfile.upsert(
          buildUserProfileRow({
            user_id: userId,
            ...(prevState?.profile || {}),
            avatarUrl,
          })
        );
      }
    } catch {
      // Fallback silently when SQL DB is unavailable.
    }
  }

  return updatedFileUser;
};

export const setAuthStore = (store) => {
  authStore = store || defaultAuthStore;
  setAuthMiddlewareStore(authStore);
};

export const requireAuth = (req, res, next) => authMiddleware(req, res, next);

export const register = async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const displayName = validateDisplayName(req.body?.displayName);
    const password = req.body?.password;

    if (!displayName) {
      return res.status(400).json({
        success: false,
        message: "Display name must be between 2 and 80 characters.",
      });
    }

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email address.",
      });
    }

    if (!validatePassword(password)) {
      return res.status(400).json({
        success: false,
        message: "Password must be at least 8 characters long.",
      });
    }

    const passwordHash = await hashPassword(password);
    const user = await authStore.createUser({ email, displayName, passwordHash });
    const { refreshToken, session } = await createNewSession(user.id);

    return issueAuthPayload(req, res, user, session, refreshToken, {
      status: 201,
      message: "Account created successfully.",
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return res.status(409).json({
        success: false,
        message: "An account with this email already exists.",
      });
    }

    console.error("Registration failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Could not create account.",
    });
  }
};

export const login = async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "Email and password are required.",
      });
    }

    const user = await authStore.findUserByEmail(email);
    const validPassword = user ? await verifyPassword(password, user.password_hash) : false;

    if (!user || !validPassword) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password.",
      });
    }

    if (!user.is_active) {
      return res.status(403).json({
        success: false,
        message: "This account is deactivated.",
      });
    }

    const { refreshToken, session } = await createNewSession(user.id);

    return issueAuthPayload(req, res, user, session, refreshToken, {
      status: 200,
      message: "Signed in successfully.",
    });
  } catch (error) {
    console.error("Login failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Sign in failed.",
    });
  }
};

export const refresh = async (req, res) => {
  try {
    const rawRefreshToken = extractRefreshToken(req);
    if (!rawRefreshToken) {
      return res.status(400).json({
        success: false,
        message: "Refresh token is required.",
      });
    }

    const validation = await validateRefreshSession(req, res, rawRefreshToken);
    if (!validation.ok) {
      return res.status(401).json({
        success: false,
        message: validation.message,
      });
    }

    const { nextRefreshToken, rotatedSession } = await rotateExistingSession(validation.existing);

    return issueAuthPayload(req, res, validation.user, rotatedSession, nextRefreshToken, {
      status: 200,
      message: "Session rotated.",
    });
  } catch (error) {
    console.error("Session refresh failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to rotate session.",
    });
  }
};

export const restore = async (req, res) => {
  try {
    const cookies = parseCookies(req?.headers?.cookie);
    const rawRefreshToken =
      typeof cookies[REFRESH_COOKIE_NAME] === "string" ? cookies[REFRESH_COOKIE_NAME].trim() : "";

    if (!rawRefreshToken) {
      return res.status(200).json({
        success: true,
        data: { authenticated: false },
      });
    }

    const validation = await validateRefreshSession(req, res, rawRefreshToken);
    if (!validation.ok) {
      return res.status(200).json({
        success: true,
        data: { authenticated: false },
      });
    }

    const { nextRefreshToken, rotatedSession } = await rotateExistingSession(validation.existing);

    return issueAuthPayload(req, res, validation.user, rotatedSession, nextRefreshToken, {
      status: 200,
      extra: { authenticated: true },
    });
  } catch (error) {
    console.error("Session restore failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to restore session.",
    });
  }
};

export const logout = async (req, res) => {
  try {
    const bearerClaims = verifyAccessToken(extractBearerToken(req.headers.authorization));
    const rawRefreshToken = extractRefreshToken(req);

    if (rawRefreshToken) {
      const session = await authStore.findSessionByRefreshHash(hashRefreshToken(rawRefreshToken));
      if (session) {
        await authStore.revokeSessionById(session.id, session.user_id);
      }
    } else if (bearerClaims) {
      await authStore.revokeSessionById(bearerClaims.sessionId, bearerClaims.userId);
    }

    clearRefreshCookie(req, res);

    return res.status(200).json({
      success: true,
      message: "Signed out.",
    });
  } catch (error) {
    console.error("Logout failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to sign out.",
    });
  }
};

export const changePassword = async (req, res) => {
  try {
    const currentPassword =
      typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
    const newPassword =
      typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        message: "Current and new passwords are required.",
      });
    }

    const validCurrent = await verifyPassword(currentPassword, req.auth.user.password_hash);
    if (!validCurrent) {
      return res.status(401).json({
        success: false,
        message: "Current password is incorrect.",
      });
    }

    if (!validatePassword(newPassword)) {
      return res.status(400).json({
        success: false,
        message: "New password must be at least 8 characters long.",
      });
    }

    if (currentPassword === newPassword) {
      return res.status(400).json({
        success: false,
        message: "Choose a new password different from your current one.",
      });
    }

    const nextHash = await hashPassword(newPassword);
    await authStore.updateUserPassword(req.auth.userId, nextHash);

    return res.status(200).json({
      success: true,
      message: "Password updated successfully.",
    });
  } catch (error) {
    console.error("Change password failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to update password.",
    });
  }
};

const buildResetUrl = (req, email) => {
  const rawOrigin = typeof req?.headers?.origin === "string" ? req.headers.origin.trim() : "";
  if (!rawOrigin) return "";
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return `${parsed.origin}/reset-password?email=${encodeURIComponent(email)}`;
  } catch {
    return "";
  }
};

export const forgotPassword = async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email address.",
      });
    }

    const emailConfigured = isEmailDeliveryConfigured();
    const genericMessage =
      "If an account exists for that email, a 6-digit password reset code has been prepared.";
    const user = await authStore.findUserByEmail(email);

    if (!user || !user.is_active) {
      return res.status(200).json({
        success: true,
        message: genericMessage,
        data: {
          email,
          deliveryMode: emailConfigured ? "email" : "preview",
          expiresInMinutes: Math.round(RESET_CODE_TTL_MS / 60000),
        },
      });
    }

    const code = generatePasswordResetCode();
    const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MS);

    await authStore.createPasswordReset({
      id: crypto.randomUUID(),
      userId: user.id,
      email,
      codeHash: hashPasswordResetCode(code),
      expiresAt,
    });

    const resetUrl = buildResetUrl(req, email);
    const delivery = await sendPasswordResetEmail({
      to: email,
      displayName: user.display_name,
      code,
      resetUrl,
      expiresInMinutes: Math.round(RESET_CODE_TTL_MS / 60000),
    });

    const allowPreviewCode =
      process.env.NODE_ENV !== "production" && !delivery.delivered && !emailConfigured;

    return res.status(200).json({
      success: true,
      message: delivery.delivered
        ? "If an account exists for that email, a password reset code has been sent."
        : genericMessage,
      data: {
        email,
        deliveryMode: delivery.delivered ? "email" : "preview",
        expiresInMinutes: Math.round(RESET_CODE_TTL_MS / 60000),
        ...(allowPreviewCode ? { previewResetCode: code } : {}),
      },
    });
  } catch (error) {
    console.error("Forgot password failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to start password reset.",
    });
  }
};

export const resetPassword = async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const code = normalizeResetCode(req.body?.code ?? req.body?.token);
    const newPassword =
      typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email address.",
      });
    }

    if (!code) {
      return res.status(400).json({
        success: false,
        message: "Reset code is required.",
      });
    }

    if (!validatePassword(newPassword)) {
      return res.status(400).json({
        success: false,
        message: "New password must be at least 8 characters long.",
      });
    }

    const resetRecord = await authStore.findActivePasswordResetByEmail(email);
    if (!resetRecord) {
      return res.status(400).json({
        success: false,
        message: "Invalid or expired reset code.",
      });
    }

    if (!verifyPasswordResetCode(code, resetRecord.code_hash)) {
      const updated = await authStore.recordPasswordResetFailure(
        resetRecord.id,
        RESET_MAX_ATTEMPTS
      );
      if (updated?.used_at || Number(updated?.attempts || 0) >= RESET_MAX_ATTEMPTS) {
        return res.status(400).json({
          success: false,
          message: "Too many invalid attempts. Please request a new reset code.",
        });
      }
      return res.status(400).json({
        success: false,
        message: "Invalid or expired reset code.",
      });
    }

    const user = await authStore.findUserById(resetRecord.user_id);
    if (!user || !user.is_active) {
      return res.status(400).json({
        success: false,
        message: "Invalid or expired reset code.",
      });
    }

    const nextHash = await hashPassword(newPassword);
    await authStore.updateUserPassword(user.id, nextHash);
    await authStore.consumePasswordReset(resetRecord.id);

    if (typeof authStore.revokeAllSessionsForUser === "function") {
      await authStore.revokeAllSessionsForUser(user.id);
    }

    clearRefreshCookie(req, res);

    return res.status(200).json({
      success: true,
      message: "Password updated. You can now sign in with your new password.",
    });
  } catch (error) {
    console.error("Reset password failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to reset password.",
    });
  }
};

export const profile = async (req, res) => {
  try {
    const userId = req.auth.userId;

    if (req.method === "GET") {
      const currentProfile = await loadExtendedProfile(userId);
      return res.status(200).json({
        success: true,
        data: {
          user: sanitizeUser(req.auth.user),
          profile: currentProfile,
          profileSchema: USER_PROFILE_TABLE_METADATA,
        },
      });
    }

    const parsedAccount = parseAccountUpdateFields(req.body);
    if (!parsedAccount.ok) {
      return res.status(parsedAccount.status).json({
        success: false,
        message: parsedAccount.message,
      });
    }

    const rawExtended =
      req.body?.profile && typeof req.body.profile === "object" && !Array.isArray(req.body.profile)
        ? req.body.profile
        : req.body;
    const extendedUpdates = {};
    for (const field of EXTENDED_PROFILE_FIELDS) {
      if (rawExtended?.[field] !== undefined) {
        extendedUpdates[field] = rawExtended[field];
      }
    }

    let updatedUser = req.auth.user;
    if (Object.keys(parsedAccount.updates).length > 0) {
      updatedUser = await authStore.updateUserProfile(userId, parsedAccount.updates);
      if (!updatedUser) {
        return res.status(404).json({
          success: false,
          message: "Account not found.",
        });
      }
    }

    const existingProfile = await loadExtendedProfile(userId);
    let savedProfile = existingProfile;

    if (Object.keys(extendedUpdates).length > 0) {
      savedProfile = sanitizeProfilePayload({
        ...existingProfile,
        ...extendedUpdates,
      });

      const prevState = await getFileUserState(userId);
      const baseState = prevState || { favorites: [], recentExercises: [], workout: {} };
      await saveFileUserState(userId, {
        ...baseState,
        profile: savedProfile,
      });

      if (UserProfile) {
        try {
          await UserProfile.upsert(
            buildUserProfileRow({
              user_id: userId,
              ...savedProfile,
            })
          );
        } catch {
          // Fallback silently when SQL DB is unavailable.
        }
      }
    }

    return res.status(200).json({
      success: true,
      message: "Profile updated.",
      data: {
        user: sanitizeUser(updatedUser),
        profile: savedProfile,
        profileSchema: USER_PROFILE_TABLE_METADATA,
      },
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return res.status(409).json({
        success: false,
        message: "An account with this email already exists.",
      });
    }

    console.error("Profile request failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to process profile request.",
    });
  }
};

export const profileDelete = async (req, res) => {
  try {
    const userId = req.auth.userId;
    const user = await authStore.findUserById(userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Account not found.",
      });
    }

    const prevState = await getFileUserState(userId);
    const previousAvatar = prevState?.profile?.avatarUrl || req.auth.user?.avatar_url;
    await cleanupPreviousLocalUpload(previousAvatar);

    await (authStore.deleteUser ? authStore.deleteUser(userId) : deleteFileUser(userId));
    clearRefreshCookie(req, res);

    return res.status(200).json({
      success: true,
      message: "Account and profile deleted.",
      data: {
        deletedUserId: Number(userId),
      },
    });
  } catch (error) {
    console.error("Delete profile failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to delete profile.",
    });
  }
};

export const uploadAvatar = async (req, res) => {
  const uploadedFilePath = req.file?.path;
  try {
    const imageCheck = await validateUploadedImage(
      req,
      "The selected image is empty. Choose another file."
    );
    if (!imageCheck.ok) {
      return res.status(imageCheck.status).json({
        success: false,
        message: imageCheck.message,
      });
    }

    const avatarUrl = `/uploads/${req.file.filename}`;
    const prevState = await getFileUserState(req.auth.userId);
    const previousAvatar = prevState?.profile?.avatarUrl || req.auth.user?.avatar_url;
    await cleanupPreviousLocalUpload(previousAvatar, req.file.filename);
    const updatedFileUser = await syncAvatarAcrossStores(req.auth.userId, avatarUrl, prevState, {
      createIfMissing: true,
    });

    return res.status(200).json({
      success: true,
      message: "Profile photo updated.",
      data: {
        avatarUrl,
        user: { ...sanitizeUser(updatedFileUser || req.auth.user), avatarUrl },
        profileSchema: USER_PROFILE_TABLE_METADATA,
      },
    });
  } catch (error) {
    await removeUploadedFile(uploadedFilePath);
    console.error("Avatar upload failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to upload profile photo.",
    });
  }
};

export const removeAvatar = async (req, res) => {
  try {
    const prevState = await getFileUserState(req.auth.userId);
    const previousAvatar = prevState?.profile?.avatarUrl || req.auth.user?.avatar_url;
    await cleanupPreviousLocalUpload(previousAvatar);
    const updatedFileUser = await syncAvatarAcrossStores(req.auth.userId, "", prevState);

    return res.status(200).json({
      success: true,
      message: "Profile photo removed.",
      data: {
        avatarUrl: null,
        user: { ...sanitizeUser(updatedFileUser || req.auth.user), avatarUrl: null },
        profileSchema: USER_PROFILE_TABLE_METADATA,
      },
    });
  } catch (error) {
    console.error("Remove avatar failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to remove profile photo.",
    });
  }
};

const sanitizeUserStatePayload = (raw) => {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};

  return {
    favorites: sanitizeFavorites(input.favorites),
    recentExercises: Array.isArray(input.recentExercises) ? input.recentExercises.slice(0, 12) : [],
    profile: sanitizeProfilePayload(input.profile),
    workout: sanitizeWorkoutState(input.workout),
  };
};

// Top-level user-state sync handlers (GET/PUT /api/user-state): sanitize the
// client snapshot via domain helpers, persist to fileAuthStore (or an injected
// test store), and mirror profile fields and workout goals to SQL when available.
export const getUserState = async (req, res) => {
  try {
    const record = await authStore.getUserState(req.auth.userId);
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
};

export const saveUserState = async (req, res) => {
  try {
    const payload = sanitizeUserStatePayload(req.body);
    const { record, user } = await authStore.saveUserState(req.auth.userId, payload);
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
};
