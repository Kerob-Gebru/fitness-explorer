/**
 * authMiddleware.js
 *
 * Verifies the bearer access token and confirms the user and session are active
 * before attaching req.auth.
 */
import { AuthSession, User } from "../models/User.js";
import { asyncHandler, extractBearerToken, fail, verifyAccessToken } from "../utils/authHelpers.js";

const defaultAuthStore = {
  findUserById: (id) => {
    if (!User) throw new Error("User model is unavailable. Ensure Sequelize and MySQL are configured.");
    return User.findByPk(id);
  },
  findSessionById: (id) => {
    if (!AuthSession) {
      throw new Error("AuthSession model is unavailable. Ensure Sequelize and MySQL are configured.");
    }
    return AuthSession.findByPk(id);
  },
};

let activeAuthStore = defaultAuthStore;

export const setAuthMiddlewareStore = (store) => {
  activeAuthStore = store || defaultAuthStore;
};

export const requireAuth = asyncHandler("Unable to verify session.", async (req, res, next) => {
  const claims = verifyAccessToken(extractBearerToken(req.headers.authorization));
  if (!claims) return fail(res, 401, "Authentication required. Please sign in again.");

  const [user, session] = await Promise.all([
    activeAuthStore.findUserById(claims.userId),
    activeAuthStore.findSessionById(claims.sessionId),
  ]);

  if (
    !user ||
    !user.is_active ||
    !session ||
    Number(session.user_id) !== Number(user.id) ||
    session.revoked_at ||
    new Date(session.expires_at).getTime() <= Date.now()
  ) {
    return fail(res, 401, "Your session has expired or been revoked. Please sign in again.");
  }

  req.auth = { userId: Number(user.id), sessionId: String(session.id), user, session };
  return next();
});
