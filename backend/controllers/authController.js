// HTTP handlers for authentication, session rotation, password reset,
// user profile/avatar management, and synced user-state persistence.
import crypto from "node:crypto";
import {
  requireAuth as authMiddleware,
  setAuthMiddlewareStore,
} from "../middleware/authMiddleware.js";
import { sanitizeFavorites } from "../models/Favorite.js";
import {
  AUTH_SESSION_TABLE_METADATA,
  USER_PROFILE_TABLE_METADATA,
  createSqlAuthStore,
  sanitizeProfilePayload,
} from "../models/User.js";
import { sanitizeWorkoutState } from "../models/Workout.js";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_COOKIE_NAME,
  REFRESH_TOKEN_TTL_MS,
  RESET_CODE_TTL_MS,
  RESET_MAX_ATTEMPTS,
  clearRefreshCookie,
  extractBearerToken,
  extractRefreshToken,
  generatePasswordResetCode,
  generateRefreshToken,
  hashPassword,
  hashPasswordResetCode,
  hashRefreshToken,
  isEmailDeliveryConfigured,
  isUniqueConstraintError,
  normalizeEmail,
  normalizeResetCode,
  parseAccountUpdateFields,
  parseCookies,
  sanitizeSession,
  sanitizeUser,
  sendPasswordResetEmail,
  setRefreshCookie,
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

const defaultAuthStore = createSqlAuthStore();
let authStore = defaultAuthStore;
setAuthMiddlewareStore(authStore);

export const setAuthStore = (store) => {
  authStore = store || defaultAuthStore;
  setAuthMiddlewareStore(authStore);
};

export const requireAuth = (req, res, next) => authMiddleware(req, res, next);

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

const validateAndRotateRefresh = async (req, res, rawRefreshToken) => {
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

  const nextRefreshToken = generateRefreshToken();
  const rotatedSession = await authStore.rotateSession({
    oldSessionId: existing.id,
    newSessionId: crypto.randomUUID(),
    newRefreshTokenHash: hashRefreshToken(nextRefreshToken),
    newExpiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
  });
  return { ok: true, user, nextRefreshToken, rotatedSession };
};

const loadProfileSnapshot = async (userId) => {
  if (typeof authStore.loadExtendedProfile === "function") {
    return authStore.loadExtendedProfile(userId);
  }
  const state = await authStore.getUserState?.(userId);
  return sanitizeProfilePayload(state?.profile);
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
      return res.status(400).json({ success: false, message: "Please enter a valid email address." });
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
    return res.status(500).json({ success: false, message: "Could not create account." });
  }
};

export const login = async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!email || !password) {
      return res.status(400).json({ success: false, message: "Email and password are required." });
    }

    const user = await authStore.findUserByEmail(email);
    const validPassword = user ? await verifyPassword(password, user.password_hash) : false;
    if (!user || !validPassword) {
      return res.status(401).json({ success: false, message: "Invalid email or password." });
    }
    if (!user.is_active) {
      return res.status(403).json({ success: false, message: "This account is deactivated." });
    }

    const { refreshToken, session } = await createNewSession(user.id);
    return issueAuthPayload(req, res, user, session, refreshToken, {
      status: 200,
      message: "Signed in successfully.",
    });
  } catch (error) {
    console.error("Login failed:", error.message);
    return res.status(500).json({ success: false, message: "Sign in failed." });
  }
};

export const refresh = async (req, res) => {
  try {
    const rawRefreshToken = extractRefreshToken(req);
    if (!rawRefreshToken) {
      return res.status(400).json({ success: false, message: "Refresh token is required." });
    }

    const result = await validateAndRotateRefresh(req, res, rawRefreshToken);
    if (!result.ok) {
      return res.status(401).json({ success: false, message: result.message });
    }

    return issueAuthPayload(req, res, result.user, result.rotatedSession, result.nextRefreshToken, {
      status: 200,
      message: "Session rotated.",
    });
  } catch (error) {
    console.error("Session refresh failed:", error.message);
    return res.status(500).json({ success: false, message: "Failed to rotate session." });
  }
};

export const restore = async (req, res) => {
  try {
    const cookies = parseCookies(req?.headers?.cookie);
    const rawRefreshToken =
      typeof cookies[REFRESH_COOKIE_NAME] === "string" ? cookies[REFRESH_COOKIE_NAME].trim() : "";

    if (!rawRefreshToken) {
      return res.status(200).json({ success: true, data: { authenticated: false } });
    }

    const result = await validateAndRotateRefresh(req, res, rawRefreshToken);
    if (!result.ok) {
      return res.status(200).json({ success: true, data: { authenticated: false } });
    }

    return issueAuthPayload(req, res, result.user, result.rotatedSession, result.nextRefreshToken, {
      status: 200,
      extra: { authenticated: true },
    });
  } catch (error) {
    console.error("Session restore failed:", error.message);
    return res.status(500).json({ success: false, message: "Failed to restore session." });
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
    return res.status(200).json({ success: true, message: "Signed out." });
  } catch (error) {
    console.error("Logout failed:", error.message);
    return res.status(500).json({ success: false, message: "Failed to sign out." });
  }
};

export const changePassword = async (req, res) => {
  try {
    const currentPassword =
      typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
    const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        message: "Current and new passwords are required.",
      });
    }

    const validCurrent = await verifyPassword(currentPassword, req.auth.user.password_hash);
    if (!validCurrent) {
      return res.status(401).json({ success: false, message: "Current password is incorrect." });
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

    await authStore.updateUserPassword(req.auth.userId, await hashPassword(newPassword));
    return res.status(200).json({ success: true, message: "Password updated successfully." });
  } catch (error) {
    console.error("Change password failed:", error.message);
    return res.status(500).json({ success: false, message: "Failed to update password." });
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
      return res.status(400).json({ success: false, message: "Please enter a valid email address." });
    }

    const emailConfigured = isEmailDeliveryConfigured();
    const expiresInMinutes = Math.round(RESET_CODE_TTL_MS / 60000);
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
          expiresInMinutes,
        },
      });
    }

    const code = generatePasswordResetCode();
    await authStore.createPasswordReset({
      id: crypto.randomUUID(),
      userId: user.id,
      email,
      codeHash: hashPasswordResetCode(code),
      expiresAt: new Date(Date.now() + RESET_CODE_TTL_MS),
    });

    const delivery = await sendPasswordResetEmail({
      to: email,
      displayName: user.display_name,
      code,
      resetUrl: buildResetUrl(req, email),
      expiresInMinutes,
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
        expiresInMinutes,
        ...(allowPreviewCode ? { previewResetCode: code } : {}),
      },
    });
  } catch (error) {
    console.error("Forgot password failed:", error.message);
    return res.status(500).json({ success: false, message: "Failed to start password reset." });
  }
};

export const resetPassword = async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const code = normalizeResetCode(req.body?.code ?? req.body?.token);
    const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

    if (!email) {
      return res.status(400).json({ success: false, message: "Please enter a valid email address." });
    }
    if (!code) {
      return res.status(400).json({ success: false, message: "Reset code is required." });
    }
    if (!validatePassword(newPassword)) {
      return res.status(400).json({
        success: false,
        message: "New password must be at least 8 characters long.",
      });
    }

    const resetRecord = await authStore.findActivePasswordResetByEmail(email);
    if (!resetRecord) {
      return res.status(400).json({ success: false, message: "Invalid or expired reset code." });
    }

    if (!verifyPasswordResetCode(code, resetRecord.code_hash)) {
      const updated = await authStore.recordPasswordResetFailure(
        resetRecord.id,
        RESET_MAX_ATTEMPTS
      );
      const lockedOut = Boolean(updated?.used_at || Number(updated?.attempts || 0) >= RESET_MAX_ATTEMPTS);
      return res.status(400).json({
        success: false,
        message: lockedOut
          ? "Too many invalid attempts. Please request a new reset code."
          : "Invalid or expired reset code.",
      });
    }

    const user = await authStore.findUserById(resetRecord.user_id);
    if (!user || !user.is_active) {
      return res.status(400).json({ success: false, message: "Invalid or expired reset code." });
    }

    await authStore.updateUserPassword(user.id, await hashPassword(newPassword));
    await authStore.consumePasswordReset(resetRecord.id);
    await authStore.revokeAllSessionsForUser?.(user.id);
    clearRefreshCookie(req, res);

    return res.status(200).json({
      success: true,
      message: "Password updated. You can now sign in with your new password.",
    });
  } catch (error) {
    console.error("Reset password failed:", error.message);
    return res.status(500).json({ success: false, message: "Failed to reset password." });
  }
};

export const profile = async (req, res) => {
  try {
    const userId = req.auth.userId;

    if (req.method === "GET") {
      return res.status(200).json({
        success: true,
        data: {
          user: sanitizeUser(req.auth.user),
          profile: await loadProfileSnapshot(userId),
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

    let updatedUser = req.auth.user;
    if (Object.keys(parsedAccount.updates).length > 0) {
      updatedUser = await authStore.updateUserProfile(userId, parsedAccount.updates);
      if (!updatedUser) {
        return res.status(404).json({ success: false, message: "Account not found." });
      }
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

    let savedProfile = await loadProfileSnapshot(userId);
    if (Object.keys(extendedUpdates).length > 0) {
      if (typeof authStore.saveExtendedProfile === "function") {
        savedProfile = await authStore.saveExtendedProfile(userId, extendedUpdates);
      } else {
        savedProfile = sanitizeProfilePayload({ ...savedProfile, ...extendedUpdates });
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
    return res.status(500).json({ success: false, message: "Failed to process profile request." });
  }
};

export const profileDelete = async (req, res) => {
  try {
    const userId = req.auth.userId;
    const user = await authStore.findUserById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: "Account not found." });
    }

    const currentProfile = await loadProfileSnapshot(userId);
    await cleanupPreviousLocalUpload(currentProfile?.avatarUrl || req.auth.user?.avatar_url);
    await authStore.deleteUser(userId);
    clearRefreshCookie(req, res);

    return res.status(200).json({
      success: true,
      message: "Account and profile deleted.",
      data: { deletedUserId: Number(userId) },
    });
  } catch (error) {
    console.error("Delete profile failed:", error.message);
    return res.status(500).json({ success: false, message: "Failed to delete profile." });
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
    const currentProfile = await loadProfileSnapshot(req.auth.userId);
    await cleanupPreviousLocalUpload(
      currentProfile?.avatarUrl || req.auth.user?.avatar_url,
      req.file.filename
    );
    await authStore.updateAvatar?.(req.auth.userId, avatarUrl);

    return res.status(200).json({
      success: true,
      message: "Profile photo updated.",
      data: {
        avatarUrl,
        user: { ...sanitizeUser(req.auth.user), avatarUrl },
        profileSchema: USER_PROFILE_TABLE_METADATA,
      },
    });
  } catch (error) {
    await removeUploadedFile(uploadedFilePath);
    console.error("Avatar upload failed:", error.message);
    return res.status(500).json({ success: false, message: "Failed to upload profile photo." });
  }
};

export const removeAvatar = async (req, res) => {
  try {
    const currentProfile = await loadProfileSnapshot(req.auth.userId);
    await cleanupPreviousLocalUpload(currentProfile?.avatarUrl || req.auth.user?.avatar_url);
    await authStore.updateAvatar?.(req.auth.userId, "");

    return res.status(200).json({
      success: true,
      message: "Profile photo removed.",
      data: {
        avatarUrl: null,
        user: { ...sanitizeUser(req.auth.user), avatarUrl: null },
        profileSchema: USER_PROFILE_TABLE_METADATA,
      },
    });
  } catch (error) {
    console.error("Remove avatar failed:", error.message);
    return res.status(500).json({ success: false, message: "Failed to remove profile photo." });
  }
};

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
    return res.status(500).json({ success: false, message: "Failed to load saved user data." });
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
    return res.status(500).json({ success: false, message: "Failed to save user data." });
  }
};
