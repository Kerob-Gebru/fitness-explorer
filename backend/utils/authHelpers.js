/**
 * authHelpers.js
 *
 * Shared authentication, validation, cookie, token, email, and Express
 * handler utilities used across middleware, models, and controllers.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logError, logInfo } from "./logger.js";

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const RESET_CODE_TTL_MS = 15 * 60 * 1000;
export const RESET_MAX_ATTEMPTS = 5;
export const REFRESH_COOKIE_NAME = "fe_refresh_token";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const secretFilePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../data/.auth-secret"
);

const resolveSigningSecret = () => {
  const configured = process.env.AUTH_TOKEN_SECRET?.trim();
  if (configured) return configured;
  try {
    const existing = fs.readFileSync(secretFilePath, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    // Secret file does not exist yet.
  }
  const generated = crypto.randomBytes(32).toString("hex");
  try {
    fs.mkdirSync(path.dirname(secretFilePath), { recursive: true });
    fs.writeFileSync(secretFilePath, generated, { encoding: "utf8", mode: 0o600 });
  } catch {
    // Fall back to in-memory secret if filesystem is read-only.
  }
  return generated;
};

const PROCESS_SIGNING_SECRET = resolveSigningSecret();

export const fail = (res, status, message) => res.status(status).json({ success: false, message });

export const asyncHandler =
  (fallbackMessage, handler, { conflictMessage } = {}) =>
  async (req, res, next) => {
    try {
      return await handler(req, res, next);
    } catch (error) {
      if (conflictMessage && isUniqueConstraintError(error)) {
        return fail(res, 409, conflictMessage);
      }
      console.error(`${fallbackMessage}`, error.message);
      return fail(res, 500, fallbackMessage);
    }
  };

export const parseCookies = (cookieHeader) => {
  const cookies = {};
  if (typeof cookieHeader !== "string" || !cookieHeader) return cookies;
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
};

const scryptAsync = (password, salt) =>
  new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve(key)));
  });

export const normalizeEmail = (rawEmail) => {
  if (typeof rawEmail !== "string") return "";
  const trimmed = rawEmail.trim().toLowerCase();
  return trimmed && trimmed.length <= 254 && EMAIL_PATTERN.test(trimmed) ? trimmed : "";
};

export const validateDisplayName = (rawName) => {
  if (typeof rawName !== "string") return "";
  const trimmed = rawName.trim().replace(/\s+/g, " ");
  return trimmed.length >= 2 && trimmed.length <= 80 ? trimmed : "";
};

export const validatePassword = (rawPassword) =>
  typeof rawPassword === "string" && rawPassword.length >= 8 && rawPassword.length <= 128;

export const hashPassword = async (password) => {
  const salt = crypto.randomBytes(16).toString("hex");
  const derivedKey = await scryptAsync(password, salt);
  return `scrypt$${salt}$${derivedKey.toString("hex")}`;
};

export const verifyPassword = async (password, storedHash) => {
  if (typeof password !== "string" || typeof storedHash !== "string") return false;
  const [scheme, salt, hexDigest, ...extra] = storedHash.split("$");
  if (scheme !== "scrypt" || !salt || !hexDigest || extra.length) return false;
  const expected = Buffer.from(hexDigest, "hex");
  const actual = await scryptAsync(password, salt);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
};

export const generateRefreshToken = () => crypto.randomBytes(32).toString("base64url");

export const hashRefreshToken = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

export const generatePasswordResetCode = () => String(crypto.randomInt(100000, 1000000));

export const normalizeResetCode = (rawCode) =>
  typeof rawCode === "string" ? rawCode.trim().replace(/\s+/g, "") : "";

export const hashPasswordResetCode = (code) =>
  crypto.createHash("sha256").update(normalizeResetCode(String(code || ""))).digest("hex");

export const verifyPasswordResetCode = (code, expectedHash) => {
  const cleanCode = normalizeResetCode(String(code || ""));
  if (!cleanCode || typeof expectedHash !== "string" || expectedHash.length !== 64) return false;
  const actual = Buffer.from(hashPasswordResetCode(cleanCode), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};

const signSegment = (data) =>
  crypto.createHmac("sha256", PROCESS_SIGNING_SECRET).update(data).digest("base64url");

export const signAccessToken = ({ userId, sessionId, email }) => {
  const now = Math.floor(Date.now() / 1000);
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const headerAndPayload = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    sub: String(userId),
    sid: String(sessionId),
    email: String(email),
    iat: now,
    exp: now + ACCESS_TOKEN_TTL_SECONDS,
  })}`;
  return `${headerAndPayload}.${signSegment(headerAndPayload)}`;
};

export const verifyAccessToken = (token) => {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !p)) return null;
  const [header, payload, signature] = parts;
  const actualSig = Buffer.from(signature);
  const expectedSig = Buffer.from(signSegment(`${header}.${payload}`));
  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const now = Math.floor(Date.now() / 1000);
    if (!parsed?.sub || !parsed?.sid || typeof parsed.exp !== "number" || parsed.exp <= now) {
      return null;
    }
    return {
      userId: Number(parsed.sub),
      sessionId: String(parsed.sid),
      email: String(parsed.email || ""),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
};

export const extractBearerToken = (header) => {
  if (typeof header !== "string") return "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : "";
};

export const extractValidGoalUpdates = (goals) => {
  if (!goals || typeof goals !== "object" || Array.isArray(goals)) return {};
  const updates = {};
  if (Number.isInteger(goals.weekly) && goals.weekly >= 1 && goals.weekly <= 14) {
    updates.weekly_workout_goal = goals.weekly;
  }
  if (Number.isInteger(goals.monthly) && goals.monthly >= 1 && goals.monthly <= 60) {
    updates.monthly_workout_goal = goals.monthly;
  }
  return updates;
};

export const isUniqueConstraintError = (error) =>
  error?.code === "EMAIL_CONFLICT" ||
  error?.name === "SequelizeUniqueConstraintError" ||
  [error?.code, error?.parent?.code, error?.original?.code].includes("ER_DUP_ENTRY");

const cookieOptions = (req) => ({
  httpOnly: true,
  sameSite: "lax",
  secure: Boolean(req?.secure || req?.headers?.["x-forwarded-proto"] === "https"),
  path: "/api/auth",
});

export const setRefreshCookie = (req, res, refreshToken) => {
  if (typeof res?.cookie === "function") {
    res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
      ...cookieOptions(req),
      maxAge: REFRESH_TOKEN_TTL_MS,
    });
  }
};

export const clearRefreshCookie = (req, res) => {
  if (typeof res?.clearCookie === "function") {
    res.clearCookie(REFRESH_COOKIE_NAME, cookieOptions(req));
  }
};

export const extractRefreshToken = (req) => {
  const fromBody = typeof req?.body?.refreshToken === "string" ? req.body.refreshToken.trim() : "";
  if (fromBody) return fromBody;
  const cookies = parseCookies(req?.headers?.cookie);
  return typeof cookies[REFRESH_COOKIE_NAME] === "string" ? cookies[REFRESH_COOKIE_NAME].trim() : "";
};

export const createNewSession = async (store, userId) => {
  const refreshToken = generateRefreshToken();
  const session = await store.createSession({
    id: crypto.randomUUID(),
    userId,
    refreshTokenHash: hashRefreshToken(refreshToken),
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
    tokenFamilyId: crypto.randomUUID(),
  });
  return { refreshToken, session };
};

export const validateAndRotateRefresh = async (store, req, res, rawRefreshToken) => {
  const existing = await store.findSessionByRefreshHash(hashRefreshToken(rawRefreshToken));
  if (!existing) {
    clearRefreshCookie(req, res);
    return { ok: false, message: "Invalid refresh token." };
  }
  if (existing.revoked_at || existing.replaced_by_session_id) {
    await store.revokeFamily(existing.user_id, existing.token_family_id);
    clearRefreshCookie(req, res);
    return { ok: false, message: "Session token reuse detected. Please sign in again." };
  }
  if (new Date(existing.expires_at).getTime() <= Date.now()) {
    await store.revokeSessionById(existing.id, existing.user_id);
    clearRefreshCookie(req, res);
    return { ok: false, message: "Refresh token expired. Please sign in again." };
  }
  const user = await store.findUserById(existing.user_id);
  if (!user || !user.is_active) {
    await store.revokeFamily(existing.user_id, existing.token_family_id);
    clearRefreshCookie(req, res);
    return { ok: false, message: "Account unavailable." };
  }
  const nextRefreshToken = generateRefreshToken();
  const rotatedSession = await store.rotateSession({
    oldSessionId: existing.id,
    newSessionId: crypto.randomUUID(),
    newRefreshTokenHash: hashRefreshToken(nextRefreshToken),
    newExpiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
  });
  return { ok: true, user, nextRefreshToken, rotatedSession };
};

export const buildResetUrl = (req, email) => {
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

export const createPasswordResetStore = () => {
  const resets = [];
  return {
    createPasswordReset: async ({ id, userId, email, codeHash, expiresAt }) => {
      const now = new Date().toISOString();
      for (const entry of resets) {
        if (!entry.used_at && (Number(entry.user_id) === Number(userId) || entry.email === email)) {
          entry.used_at = now;
        }
      }
      const record = {
        id,
        user_id: Number(userId),
        email,
        code_hash: codeHash,
        expires_at: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt),
        used_at: null,
        attempts: 0,
      };
      resets.push(record);
      return record;
    },
    findActivePasswordResetByEmail: async (email) =>
      [...resets]
        .reverse()
        .find(
          (e) => e.email === email && !e.used_at && new Date(e.expires_at).getTime() > Date.now()
        ) || null,
    recordPasswordResetFailure: async (resetId, maxAttempts = RESET_MAX_ATTEMPTS) => {
      const target = resets.find((e) => e.id === resetId);
      if (!target) return null;
      target.attempts += 1;
      if (target.attempts >= maxAttempts) target.used_at = new Date().toISOString();
      return target;
    },
    consumePasswordReset: async (resetId) => {
      const target = resets.find((e) => e.id === resetId);
      if (!target) return false;
      target.used_at = new Date().toISOString();
      return true;
    },
  };
};

export const isEmailDeliveryConfigured = () =>
  Boolean(process.env.RESEND_API_KEY?.trim() && process.env.MAIL_FROM?.trim());

export const sendPasswordResetEmail = async ({
  to,
  displayName,
  code,
  resetUrl,
  expiresInMinutes = 15,
}) => {
  if (!isEmailDeliveryConfigured()) {
    logInfo(`Password reset code prepared in preview mode for ${to}.`);
    return { delivered: false, provider: "preview" };
  }
  const text = [
    displayName ? `Hi ${displayName},` : "Hi,",
    "",
    `Your Fitness Explorer password reset code is: ${code}`,
    `This code expires in ${expiresInMinutes} minutes.`,
    resetUrl ? `Reset link: ${resetUrl}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.MAIL_FROM.trim(),
        to: [to],
        subject: "Reset your Fitness Explorer password",
        text,
      }),
    });
    if (!response.ok) {
      logError("Password reset email delivery failed:", String(response.status));
      return { delivered: false, provider: "resend" };
    }
    return { delivered: true, provider: "resend" };
  } catch (error) {
    logError("Password reset email delivery error:", error?.message || String(error));
    return { delivered: false, provider: "resend" };
  }
};

export const parseAccountUpdateFields = (body = {}) => {
  const updates = {};
  if (body?.displayName !== undefined) {
    const displayName = validateDisplayName(body.displayName);
    if (!displayName) {
      return { ok: false, status: 400, message: "Display name must be between 2 and 80 characters." };
    }
    updates.displayName = displayName;
  }
  if (body?.email !== undefined) {
    const email = normalizeEmail(body.email);
    if (!email) return { ok: false, status: 400, message: "Please enter a valid email address." };
    updates.email = email;
  }
  return { ok: true, updates };
};

export const sanitizeUser = (user) =>
  user
    ? {
        id: Number(user.id),
        email: user.email,
        displayName: user.display_name,
        avatarUrl: typeof user.avatar_url === "string" && user.avatar_url ? user.avatar_url : null,
        weeklyWorkoutGoal: Number(user.weekly_workout_goal ?? 3),
        monthlyWorkoutGoal: Number(user.monthly_workout_goal ?? 12),
        isActive: Boolean(user.is_active),
        createdAt: user.created_at,
      }
    : null;

export const sanitizeSession = (session) => {
  if (!session) return null;
  const expiresMs = new Date(session.expires_at).getTime();
  let status = "active";
  if (session.replaced_by_session_id) status = "rotated";
  else if (session.revoked_at) status = "revoked";
  else if (Number.isFinite(expiresMs) && expiresMs <= Date.now()) status = "expired";

  return {
    id: session.id,
    userId: Number(session.user_id),
    tokenFamilyId: session.token_family_id,
    replacedBySessionId: session.replaced_by_session_id || null,
    expiresAt: session.expires_at,
    revokedAt: session.revoked_at || null,
    lastUsedAt: session.last_used_at || null,
    createdAt: session.created_at,
    updatedAt: session.updated_at,
    status,
  };
};
