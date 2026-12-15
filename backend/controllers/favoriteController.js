// HTTP handlers for user favorite exercises (list, add, remove).
import { createFavoriteStore, sanitizeFavorites } from "../models/Favorite.js";

export { sanitizeFavorites };

const defaultFavoriteStore = createFavoriteStore();
let activeFavoriteStore = defaultFavoriteStore;

export const setFavoriteStore = (store) => {
  activeFavoriteStore = store || defaultFavoriteStore;
};

export const getFavorites = async (req, res) => {
  try {
    const favorites = await activeFavoriteStore.listFavorites(req.auth.userId);
    return res.status(200).json({
      success: true,
      count: favorites.length,
      data: { favorites },
    });
  } catch (error) {
    console.error("Get favorites error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to retrieve favorites.",
    });
  }
};

export const addFavorite = async (req, res) => {
  try {
    const raw =
      req.body?.exercise && typeof req.body.exercise === "object" ? req.body.exercise : req.body;
    const rawId = raw?.sourceExerciseId ?? raw?.id;
    const name = typeof raw?.name === "string" ? raw.name.trim() : "";

    if (!rawId || !name) {
      return res.status(400).json({
        success: false,
        message: "Exercise ID and name are required to save a favorite.",
      });
    }

    const result = await activeFavoriteStore.addFavorite(req.auth.userId, {
      ...raw,
      id: raw.id ?? rawId,
      name,
    });

    return res.status(201).json({
      success: true,
      message: "Favorite saved.",
      data: result,
    });
  } catch (error) {
    console.error("Add favorite error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to save favorite.",
    });
  }
};

export const removeFavorite = async (req, res) => {
  try {
    const targetId = typeof req.params.id === "string" ? req.params.id.trim() : "";
    if (!targetId) {
      return res.status(400).json({
        success: false,
        message: "Invalid favorite ID.",
      });
    }

    const { removed, favorites } = await activeFavoriteStore.removeFavorite(
      req.auth.userId,
      targetId
    );
    if (!removed) {
      return res.status(404).json({
        success: false,
        message: "Favorite not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Favorite removed.",
      data: { removedId: targetId, favorites },
    });
  } catch (error) {
    console.error("Remove favorite error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to remove favorite.",
    });
  }
};
