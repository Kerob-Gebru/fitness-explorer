// HTTP handlers for user favorite exercises (list, add, remove).
import { createFavoriteStore, sanitizeFavorites } from "../models/Favorite.js";
import { asyncHandler, fail } from "../utils/authHelpers.js";

export { sanitizeFavorites };

const defaultFavoriteStore = createFavoriteStore();
let activeFavoriteStore = defaultFavoriteStore;

export const setFavoriteStore = (store) => {
  activeFavoriteStore = store || defaultFavoriteStore;
};

export const getFavorites = asyncHandler("Failed to retrieve favorites.", async (req, res) => {
  const favorites = await activeFavoriteStore.listFavorites(req.auth.userId);
  return res.status(200).json({ success: true, count: favorites.length, data: { favorites } });
});

export const addFavorite = asyncHandler("Failed to save favorite.", async (req, res) => {
  const raw =
    req.body?.exercise && typeof req.body.exercise === "object" ? req.body.exercise : req.body;
  const rawId = raw?.sourceExerciseId ?? raw?.id;
  const name = typeof raw?.name === "string" ? raw.name.trim() : "";

  if (!rawId || !name) {
    return fail(res, 400, "Exercise ID and name are required to save a favorite.");
  }

  const result = await activeFavoriteStore.addFavorite(req.auth.userId, {
    ...raw,
    id: raw.id ?? rawId,
    name,
  });
  return res.status(201).json({ success: true, message: "Favorite saved.", data: result });
});

export const removeFavorite = asyncHandler("Failed to remove favorite.", async (req, res) => {
  const targetId = typeof req.params.id === "string" ? req.params.id.trim() : "";
  if (!targetId) return fail(res, 400, "Invalid favorite ID.");

  const { removed, favorites } = await activeFavoriteStore.removeFavorite(req.auth.userId, targetId);
  if (!removed) return fail(res, 404, "Favorite not found.");

  return res.status(200).json({
    success: true,
    message: "Favorite removed.",
    data: { removedId: targetId, favorites },
  });
});
