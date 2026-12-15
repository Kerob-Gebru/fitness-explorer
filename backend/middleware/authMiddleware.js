/**
 * authMiddleware.js
 *
 * Express middleware for bearer-token authentication. Verifies the JWT-style
 * access token signature/expiry, then confirms the user is active and the
 * session is unrevoked and unexpired before attaching req.auth.
 */
import { AuthSession, User } from "../models/User.js";
import { extractBearerToken, verifyAccessToken } from "../utils/authHelpers.js";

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

export const requireAuth = async (req, res, next) => {
  try {
    const token = extractBearerToken(req.headers.authorization);
    const claims = verifyAccessToken(token);
    if (!claims) {
      return res.status(401).json({
        success: false,
        message: "Authentication required. Please sign in again.",
      });
    }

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
      return res.status(401).json({
        success: false,
        message: "Your session has expired or been revoked. Please sign in again.",
      });
    }

    req.auth = {
      userId: Number(user.id),
      sessionId: String(session.id),
      user,
      session,
    };
    return next();
  } catch (error) {
    console.error("Auth verification failed:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to verify session.",
    });
  }
};
