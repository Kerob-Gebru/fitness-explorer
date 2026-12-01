/**
 * favoriteRoutes.js
 *
 * Favorite API routes mounted at /api/favorites: list, save, and remove
 * user favorites. All routes require a valid bearer access token (requireAuth).
 */
import express from "express";
import { requireAuth } from "../controllers/authController.js";
import { addFavorite, getFavorites, removeFavorite } from "../controllers/favoriteController.js";

export const favoriteRoutes = express.Router();

favoriteRoutes.get("/", requireAuth, getFavorites);
favoriteRoutes.post("/", requireAuth, addFavorite);
favoriteRoutes.delete("/:id", requireAuth, removeFavorite);
