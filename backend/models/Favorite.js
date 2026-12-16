// Sequelize model and query helpers for user favorites.
import { normalizeSource } from "../services/imageManifestService.js";

const initFavoriteModel = async () => {
  try {
    const [{ DataTypes }, { default: sequelize }] = await Promise.all([
      import("sequelize"),
      import("../config/db.js"),
    ]);

    return sequelize.define(
      "Favorite",
      {
        id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true, allowNull: false },
        user_id: {
          type: DataTypes.BIGINT.UNSIGNED,
          allowNull: false,
          references: { model: "users", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "CASCADE",
        },
        exercise_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "exercises", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        source: { type: DataTypes.ENUM("backend", "mock", "api"), allowNull: false },
        source_exercise_id: { type: DataTypes.STRING(191), allowNull: false },
        exercise_snapshot: { type: DataTypes.JSON, allowNull: false },
        created_at: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW },
      },
      {
        tableName: "favorites",
        timestamps: true,
        createdAt: "created_at",
        updatedAt: false,
        indexes: [
          { name: "favorites_user_source_exercise_unique", unique: true, fields: ["user_id", "source", "source_exercise_id"] },
          { name: "favorites_user_created", fields: ["user_id", "created_at"] },
          { name: "favorites_exercise", fields: ["exercise_id"] },
        ],
      }
    );
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    return null;
  }
};

export const Favorite = await initFavoriteModel();

export const sanitizeFavorites = (rawFavorites) =>
  Array.isArray(rawFavorites) ? rawFavorites.slice(0, 500) : [];

export const normalizeFavoriteRecord = (row) => {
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

const toFavoriteRow = (userId, item) => {
  const sourceExerciseId = String(item?.sourceExerciseId ?? item?.id ?? "").trim().slice(0, 191);
  if (!sourceExerciseId) return null;
  const source = normalizeSource(item?.source, sourceExerciseId);
  return {
    user_id: Number(userId),
    exercise_id: source === "backend" && /^\d+$/.test(sourceExerciseId) ? Number(sourceExerciseId) : null,
    source,
    source_exercise_id: sourceExerciseId,
    exercise_snapshot: { ...item, id: item?.id ?? sourceExerciseId, source },
  };
};

export const createFavoriteStore = (FavoriteModel = Favorite) => {
  const requireModel = () => {
    if (!FavoriteModel) {
      throw new Error("Favorite model is unavailable. Ensure Sequelize and MySQL are configured.");
    }
    return FavoriteModel;
  };

  const listFavorites = async (userId) => {
    const rows = await requireModel().findAll({
      where: { user_id: userId },
      order: [["created_at", "DESC"]],
    });
    return rows.map(normalizeFavoriteRecord);
  };

  const addFavorite = async (userId, favoritePayload) => {
    const values = toFavoriteRow(userId, favoritePayload);
    const [record, created] = await requireModel().findOrCreate({
      where: { user_id: values.user_id, source: values.source, source_exercise_id: values.source_exercise_id },
      defaults: values,
    });
    if (!created) await record.update({ exercise_snapshot: values.exercise_snapshot });
    return { favorite: normalizeFavoriteRecord(record), favorites: await listFavorites(userId) };
  };

  const removeFavorite = async (userId, targetId) => {
    const cleanTarget = String(targetId || "").trim();
    const numericId = /^\d+$/.test(cleanTarget) ? Number(cleanTarget) : null;
    const rows = await requireModel().findAll({ where: { user_id: userId } });
    const match = rows.find(
      (row) =>
        String(row.source_exercise_id) === cleanTarget ||
        (numericId !== null && Number(row.id) === numericId)
    );
    if (!match) return { removed: false, favorites: rows.map(normalizeFavoriteRecord) };
    await match.destroy();
    return { removed: true, favorites: await listFavorites(userId) };
  };

  const replaceFavorites = async (userId, rawFavorites, transaction = undefined) => {
    const model = requireModel();
    const seen = new Set();
    const rows = [];
    for (const item of sanitizeFavorites(rawFavorites)) {
      const values = toFavoriteRow(userId, item);
      if (!values) continue;
      const key = `${values.source}:${values.source_exercise_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(values);
    }
    await model.destroy({ where: { user_id: userId }, transaction });
    if (rows.length) await model.bulkCreate(rows, { transaction });
    return rows.map((row) => row.exercise_snapshot);
  };

  return { listFavorites, addFavorite, removeFavorite, replaceFavorites };
};

export default Favorite;
