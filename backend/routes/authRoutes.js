/**
 * authRoutes.js
 *
 * Authentication API routes mounted at /api/auth: public register, login,
 * refresh, restore, and logout endpoints, plus authenticated routes for
 * profile retrieval/updates/deletion, password changes, and avatar upload/removal.
 */
import express from "express";
import { upload } from "../middleware/uploadMiddleware.js";
import {
  changePassword,
  forgotPassword,
  login,
  logout,
  profile,
  profileDelete,
  refresh,
  register,
  removeAvatar,
  requireAuth,
  resetPassword,
  restore,
  uploadAvatar,
} from "../controllers/authController.js";

export const authRoutes = express.Router();

authRoutes.post("/register", register);
authRoutes.post("/login", login);
authRoutes.post("/forgot-password", forgotPassword);
authRoutes.post("/reset-password", resetPassword);
authRoutes.post("/refresh", refresh);
authRoutes.post("/restore", restore);
authRoutes.post("/logout", logout);

authRoutes.get("/profile", requireAuth, profile);
authRoutes.patch("/profile", requireAuth, profile);
authRoutes.put("/profile", requireAuth, profile);
authRoutes.delete("/profile", requireAuth, profileDelete);
authRoutes.post("/change-password", requireAuth, changePassword);
authRoutes.post("/avatar", requireAuth, upload.single("image"), uploadAvatar);
authRoutes.delete("/avatar", requireAuth, removeAvatar);
