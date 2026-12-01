/**
 * favoriteController.js
 *
 * Dedicated HTTP handlers and payload normalization for the Favorite domain
 * (GET/POST/DELETE /api/favorites). Uses the Favorite Sequelize model when
 * SQL is available, with automatic fallback to fileAuthStore for local/preview
 * mode or injected test stores via setFavoriteStore.
 */
import Favorite from "../models/Favorite.js";
import { getUserState, saveUserState } from "../services/fileAuthStore.js";
import { normalizeSource } from "../services/imageManifestService.js";

export const sanitizeFavorites = (rawFavorites) =>
  Array.isArray(rawFavorites) ? rawFavorites.slice(0, 500) : [];

const normalizeFavoriteRecord = (row) => {
  const plain = typeof row?.get === "function" ? row.get({ plain: true }) : row;
  const snapshot =
    plain?.exercise_snapshot && typeof plain.exercise_snapshot === "object"
      ? plain.exercise_snapshot
      : {};
  return {
    ...snapshot,
    id: snapshot.id ?? plain.source_exercise_id ?? plain.id,
    favoriteId: plain.id ?? null,
    source: plain.source ?? snapshot.source ?? "api",
    sourceExerciseId: String(plain.source_exercise_id ?? snapshot.id ?? plain.id ?? ""),
  };
};

const defaultFavoriteStore = {
  listFavorites: async (userId) => {
    if (Favorite) {
      try {
        const rows = await Favorite.findAll({
          where: { user_id: userId },
          order: [["created_at", "DESC"]],
        });
        if (rows.length > 0) {
          return rows.map(normalizeFavoriteRecord);
        }
      } catch {
        // Fallback silently to fileAuthStore when SQL DB is unavailable.
      }
    }

    const fileState = await getUserState(userId);
    return sanitizeFavorites(fileState?.favorites);
  },

  addFavorite: async (userId, favoritePayload) => {
    const sourceExerciseId = String(
      favoritePayload.sourceExerciseId ?? favoritePayload.id ?? ""
    ).trim();
    const source = normalizeSource(favoritePayload.source, sourceExerciseId);
    const snapshot = {
      ...favoritePayload,
      id: favoritePayload.id ?? sourceExerciseId,
      source,
    };

    if (Favorite) {
      try {
        const numericId =
          source === "backend" && /^\d+$/.test(sourceExerciseId)
            ? Number(sourceExerciseId)
            : null;
        const [record, created] = await Favorite.findOrCreate({
          where: {
            user_id: userId,
            source,
            source_exercise_id: sourceExerciseId,
          },
          defaults: {
            user_id: userId,
            exercise_id: numericId,
            source,
            source_exercise_id: sourceExerciseId,
            exercise_snapshot: snapshot,
          },
        });
        if (!created) {
          await record.update({ exercise_snapshot: snapshot });
        }
      } catch {
        // Fallback silently to fileAuthStore when SQL DB is unavailable.
      }
    }

    const prevState = (await getUserState(userId)) || {
      favorites: [],
      recentExercises: [],
      workout: {},
    };
    const existing = sanitizeFavorites(prevState.favorites).filter(
      (item) => String(item?.id) !== sourceExerciseId
    );
    const nextFavorites = [snapshot, ...existing].slice(0, 500);
    await saveUserState(userId, { ...prevState, favorites: nextFavorites });
    return { favorite: snapshot, favorites: nextFavorites };
  },

  removeFavorite: async (userId, targetId) => {
    const cleanTarget = String(targetId || "").trim();
    let removedInSql = false;

    if (Favorite) {
      try {
        const numericId = /^\d+$/.test(cleanTarget) ? Number(cleanTarget) : null;
        const rows = await Favorite.findAll({ where: { user_id: userId } });
        const match = rows.find(
          (row) =>
            String(row.source_exercise_id) === cleanTarget ||
            (numericId !== null && Number(row.id) === numericId)
        );
        if (match) {
          await match.destroy();
          removedInSql = true;
        }
      } catch {
        // Fallback silently to fileAuthStore when SQL DB is unavailable.
      }
    }

    const prevState = await getUserState(userId);
    const prevFavorites = sanitizeFavorites(prevState?.favorites);
    const nextFavorites = prevFavorites.filter(
      (item) => String(item?.id) !== cleanTarget && String(item?.favoriteId) !== cleanTarget
    );

    const removedInFile = nextFavorites.length !== prevFavorites.length;
    if (prevState && removedInFile) {
      await saveUserState(userId, { ...prevState, favorites: nextFavorites });
    }

    return {
      removed: removedInSql || removedInFile,
      favorites: nextFavorites,
    };
  },
};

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
