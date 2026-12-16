// HTTP handlers for authentication, session rotation, password reset,
// user profile/avatar management, and synced user-state persistence.
import crypto from "node:crypto";
import {
  requireAuth as authMiddleware,
  setAuthMiddlewareStore,
} from "../middleware/authMiddleware.js";
import {
  AUTH_SESSION_TABLE_METADATA,
  EXTENDED_PROFILE_FIELDS,
  USER_PROFILE_TABLE_METADATA,
  createSqlAuthStore,
  sanitizeProfilePayload,
  sanitizeUserStatePayload,
} from "../models/User.js";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_COOKIE_NAME,
  RESET_CODE_TTL_MS,
  RESET_MAX_ATTEMPTS,
  asyncHandler,
  buildResetUrl,
  clearRefreshCookie,
  createNewSession,
  extractBearerToken,
  extractRefreshToken,
  fail,
  generatePasswordResetCode,
  hashPassword,
  hashPasswordResetCode,
  hashRefreshToken,
  isEmailDeliveryConfigured,
  normalizeEmail,
  normalizeResetCode,
  parseAccountUpdateFields,
  parseCookies,
  sanitizeSession,
  sanitizeUser,
  sendPasswordResetEmail,
  setRefreshCookie,
  signAccessToken,
  validateAndRotateRefresh,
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

const defaultAuthStore = createSqlAuthStore();
let authStore = defaultAuthStore;
setAuthMiddlewareStore(authStore);

export const setAuthStore = (store) => {
  authStore = store || defaultAuthStore;
  setAuthMiddlewareStore(authStore);
};

export const requireAuth = (req, res, next) => authMiddleware(req, res, next);

const issueAuthPayload = (
  req,
  res,
  user,
  session,
  refreshToken,
  { status = 200, message, extra = {} } = {}
) => {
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
      accessToken: signAccessToken({ userId: user.id, sessionId: session.id, email: user.email }),
      refreshToken,
      expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS,
    },
  });
};

const loadProfileSnapshot = async (userId) => {
  if (typeof authStore.loadExtendedProfile === "function") {
    return authStore.loadExtendedProfile(userId);
  }
  const state = await authStore.getUserState?.(userId);
  return sanitizeProfilePayload(state?.profile);
};

export const register = asyncHandler(
  "Could not create account.",
  async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const displayName = validateDisplayName(req.body?.displayName);
    const password = req.body?.password;

    if (!displayName) return fail(res, 400, "Display name must be between 2 and 80 characters.");
    if (!email) return fail(res, 400, "Please enter a valid email address.");
    if (!validatePassword(password)) return fail(res, 400, "Password must be at least 8 characters long.");

    const user = await authStore.createUser({
      email,
      displayName,
      passwordHash: await hashPassword(password),
    });
    const { refreshToken, session } = await createNewSession(authStore, user.id);

    return issueAuthPayload(req, res, user, session, refreshToken, {
      status: 201,
      message: "Account created successfully.",
    });
  },
  { conflictMessage: "An account with this email already exists." }
);

export const login = asyncHandler("Sign in failed.", async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!email || !password) return fail(res, 400, "Email and password are required.");

  const user = await authStore.findUserByEmail(email);
  const valid = user ? await verifyPassword(password, user.password_hash) : false;
  if (!user || !valid) return fail(res, 401, "Invalid email or password.");
  if (!user.is_active) return fail(res, 403, "This account is deactivated.");

  const { refreshToken, session } = await createNewSession(authStore, user.id);
  return issueAuthPayload(req, res, user, session, refreshToken, {
    message: "Signed in successfully.",
  });
});

export const refresh = asyncHandler("Failed to rotate session.", async (req, res) => {
  const rawRefreshToken = extractRefreshToken(req);
  if (!rawRefreshToken) return fail(res, 400, "Refresh token is required.");

  const result = await validateAndRotateRefresh(authStore, req, res, rawRefreshToken);
  if (!result.ok) return fail(res, 401, result.message);

  return issueAuthPayload(req, res, result.user, result.rotatedSession, result.nextRefreshToken, {
    message: "Session rotated.",
  });
});

export const restore = asyncHandler("Failed to restore session.", async (req, res) => {
  const cookies = parseCookies(req?.headers?.cookie);
  const rawRefreshToken =
    typeof cookies[REFRESH_COOKIE_NAME] === "string" ? cookies[REFRESH_COOKIE_NAME].trim() : "";
  if (!rawRefreshToken) return res.status(200).json({ success: true, data: { authenticated: false } });

  const result = await validateAndRotateRefresh(authStore, req, res, rawRefreshToken);
  if (!result.ok) return res.status(200).json({ success: true, data: { authenticated: false } });

  return issueAuthPayload(req, res, result.user, result.rotatedSession, result.nextRefreshToken, {
    extra: { authenticated: true },
  });
});

export const logout = asyncHandler("Failed to sign out.", async (req, res) => {
  const bearerClaims = verifyAccessToken(extractBearerToken(req.headers.authorization));
  const rawRefreshToken = extractRefreshToken(req);

  if (rawRefreshToken) {
    const session = await authStore.findSessionByRefreshHash(hashRefreshToken(rawRefreshToken));
    if (session) await authStore.revokeSessionById(session.id, session.user_id);
  } else if (bearerClaims) {
    await authStore.revokeSessionById(bearerClaims.sessionId, bearerClaims.userId);
  }

  clearRefreshCookie(req, res);
  return res.status(200).json({ success: true, message: "Signed out." });
});

export const changePassword = asyncHandler("Failed to update password.", async (req, res) => {
  const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
  const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

  if (!currentPassword || !newPassword) return fail(res, 400, "Current and new passwords are required.");
  if (!(await verifyPassword(currentPassword, req.auth.user.password_hash))) {
    return fail(res, 401, "Current password is incorrect.");
  }
  if (!validatePassword(newPassword)) return fail(res, 400, "New password must be at least 8 characters long.");
  if (currentPassword === newPassword) {
    return fail(res, 400, "Choose a new password different from your current one.");
  }

  await authStore.updateUserPassword(req.auth.userId, await hashPassword(newPassword));
  return res.status(200).json({ success: true, message: "Password updated successfully." });
});

export const forgotPassword = asyncHandler("Failed to start password reset.", async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  if (!email) return fail(res, 400, "Please enter a valid email address.");

  const emailConfigured = isEmailDeliveryConfigured();
  const expiresInMinutes = Math.round(RESET_CODE_TTL_MS / 60000);
  const genericMessage =
    "If an account exists for that email, a 6-digit password reset code has been prepared.";
  const user = await authStore.findUserByEmail(email);

  if (!user || !user.is_active) {
    return res.status(200).json({
      success: true,
      message: genericMessage,
      data: { email, deliveryMode: emailConfigured ? "email" : "preview", expiresInMinutes },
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
});

export const resetPassword = asyncHandler("Failed to reset password.", async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const code = normalizeResetCode(req.body?.code ?? req.body?.token);
  const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

  if (!email) return fail(res, 400, "Please enter a valid email address.");
  if (!code) return fail(res, 400, "Reset code is required.");
  if (!validatePassword(newPassword)) return fail(res, 400, "New password must be at least 8 characters long.");

  const resetRecord = await authStore.findActivePasswordResetByEmail(email);
  if (!resetRecord) return fail(res, 400, "Invalid or expired reset code.");

  if (!verifyPasswordResetCode(code, resetRecord.code_hash)) {
    const updated = await authStore.recordPasswordResetFailure(resetRecord.id, RESET_MAX_ATTEMPTS);
    const lockedOut = Boolean(updated?.used_at || Number(updated?.attempts || 0) >= RESET_MAX_ATTEMPTS);
    return fail(
      res,
      400,
      lockedOut ? "Too many invalid attempts. Please request a new reset code." : "Invalid or expired reset code."
    );
  }

  const user = await authStore.findUserById(resetRecord.user_id);
  if (!user || !user.is_active) return fail(res, 400, "Invalid or expired reset code.");

  await authStore.updateUserPassword(user.id, await hashPassword(newPassword));
  await authStore.consumePasswordReset(resetRecord.id);
  await authStore.revokeAllSessionsForUser?.(user.id);
  clearRefreshCookie(req, res);

  return res.status(200).json({
    success: true,
    message: "Password updated. You can now sign in with your new password.",
  });
});

export const profile = asyncHandler(
  "Failed to process profile request.",
  async (req, res) => {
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
    if (!parsedAccount.ok) return fail(res, parsedAccount.status, parsedAccount.message);

    let updatedUser = req.auth.user;
    if (Object.keys(parsedAccount.updates).length > 0) {
      updatedUser = await authStore.updateUserProfile(userId, parsedAccount.updates);
      if (!updatedUser) return fail(res, 404, "Account not found.");
    }

    const rawExtended =
      req.body?.profile && typeof req.body.profile === "object" && !Array.isArray(req.body.profile)
        ? req.body.profile
        : req.body;
    const extendedUpdates = Object.fromEntries(
      EXTENDED_PROFILE_FIELDS.filter((field) => rawExtended?.[field] !== undefined).map((field) => [
        field,
        rawExtended[field],
      ])
    );

    let savedProfile = await loadProfileSnapshot(userId);
    if (Object.keys(extendedUpdates).length > 0) {
      savedProfile =
        typeof authStore.saveExtendedProfile === "function"
          ? await authStore.saveExtendedProfile(userId, extendedUpdates)
          : sanitizeProfilePayload({ ...savedProfile, ...extendedUpdates });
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
  },
  { conflictMessage: "An account with this email already exists." }
);

export const profileDelete = asyncHandler("Failed to delete profile.", async (req, res) => {
  const userId = req.auth.userId;
  const user = await authStore.findUserById(userId);
  if (!user) return fail(res, 404, "Account not found.");

  const currentProfile = await loadProfileSnapshot(userId);
  await cleanupPreviousLocalUpload(currentProfile?.avatarUrl || req.auth.user?.avatar_url);
  await authStore.deleteUser(userId);
  clearRefreshCookie(req, res);

  return res.status(200).json({
    success: true,
    message: "Account and profile deleted.",
    data: { deletedUserId: Number(userId) },
  });
});

export const uploadAvatar = asyncHandler("Failed to upload profile photo.", async (req, res) => {
  try {
    const check = await validateUploadedImage(req, "The selected image is empty. Choose another file.");
    if (!check.ok) return fail(res, check.status, check.message);

    const avatarUrl = `/uploads/${req.file.filename}`;
    const currentProfile = await loadProfileSnapshot(req.auth.userId);
    await cleanupPreviousLocalUpload(currentProfile?.avatarUrl || req.auth.user?.avatar_url, req.file.filename);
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
    await removeUploadedFile(req.file?.path);
    throw error;
  }
});

export const removeAvatar = asyncHandler("Failed to remove profile photo.", async (req, res) => {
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
});

export const getUserState = asyncHandler("Failed to load saved user data.", async (req, res) => {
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
});

export const saveUserState = asyncHandler("Failed to save user data.", async (req, res) => {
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
});
