// Sequelize model and query helpers for the existing exercises table.
import { DataTypes, Op } from "sequelize";
import sequelize from "../config/db.js";
import { cleanupPreviousLocalUpload } from "../utils/fileHelpers.js";

const Exercise = sequelize.define(
  "Exercise",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
    external_id: { type: DataTypes.STRING(100), allowNull: true, unique: true },
    name: { type: DataTypes.STRING(150), allowNull: false },
    body_part: { type: DataTypes.STRING(100), allowNull: true },
    target_muscle: { type: DataTypes.STRING(100), allowNull: true },
    equipment: { type: DataTypes.STRING(100), allowNull: true },
    instructions: { type: DataTypes.TEXT, allowNull: true },
    gif_url: { type: DataTypes.STRING(500), allowNull: true },
  },
  {
    tableName: "exercises",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    indexes: [{ fields: ["body_part"] }, { fields: ["target_muscle"] }, { fields: ["equipment"] }],
  }
);

const ALLOWED_SORT_COLUMNS = new Set([
  "id",
  "name",
  "body_part",
  "target_muscle",
  "equipment",
  "created_at",
]);

export const parseExerciseId = (rawId) => {
  const id = Number(rawId);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export const parseExercisePayload = (body = {}) => {
  if (!body?.name || typeof body.name !== "string" || !body.name.trim()) return null;
  return {
    external_id: body.external_id || null,
    name: body.name.trim(),
    body_part: body.body_part || null,
    target_muscle: body.target_muscle || null,
    equipment: body.equipment || null,
    instructions: body.instructions || null,
    gif_url: body.gif_url || null,
  };
};

export const buildExerciseFilters = (filters = {}) => {
  const conditions = [];
  for (const field of ["body_part", "target_muscle", "equipment"]) {
    if (filters[field]) conditions.push({ [field]: filters[field] });
  }
  if (filters.search) {
    const pattern = `%${filters.search}%`;
    conditions.push({
      [Op.or]: ["name", "body_part", "target_muscle", "equipment"].map((col) => ({
        [col]: { [Op.like]: pattern },
      })),
    });
  }
  return conditions.length ? { [Op.and]: conditions } : {};
};

Exercise.listPaginated = async (query = {}) => {
  const safePage = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 10));
  const safeSortBy = ALLOWED_SORT_COLUMNS.has(query.sortBy) ? query.sortBy : "id";
  const safeOrder = String(query.order).toUpperCase() === "ASC" ? "ASC" : "DESC";

  const { count, rows } = await Exercise.findAndCountAll({
    where: buildExerciseFilters(query),
    order: [[safeSortBy, safeOrder]],
    limit: safeLimit,
    offset: (safePage - 1) * safeLimit,
  });

  const totalPages = Math.ceil(count / safeLimit);
  return {
    exercises: rows,
    pagination: {
      currentPage: safePage,
      limit: safeLimit,
      totalExercises: count,
      totalPages,
      hasNextPage: safePage < totalPages,
      hasPreviousPage: safePage > 1,
    },
  };
};

Exercise.syncExternalImage = async ({ storageKey, imageUrl, filename, metadata = {} }) => {
  const externalKey = storageKey.slice(0, 100);
  const existing = await Exercise.findOne({ where: { external_id: externalKey } });
  if (existing) {
    const previousUrl = existing.gif_url;
    await existing.update({ gif_url: imageUrl });
    await cleanupPreviousLocalUpload(previousUrl, filename);
    return true;
  }
  if (typeof metadata.name === "string" && metadata.name.trim()) {
    const cleanOpt = (v) => (typeof v === "string" ? v.trim().slice(0, 100) || null : null);
    await Exercise.create({
      external_id: externalKey,
      name: metadata.name.trim().slice(0, 150),
      body_part: cleanOpt(metadata.bodyPart),
      target_muscle: cleanOpt(metadata.target),
      equipment: cleanOpt(metadata.equipment),
      gif_url: imageUrl,
    });
    return true;
  }
  return false;
};

export default Exercise;
