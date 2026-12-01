// Controllers form the HTTP-facing layer: they read Express request data,
// validate it, call Sequelize model methods, and return JSON responses.
/**
 * Exercise image upload handlers (merged from uploadController.js).
 * Serves the uploaded-images manifest, and handles POST /exercises/:id/upload:
 * validates the exercise ID and uploaded image, stores the file, records it in
 * the image manifest, updates the exercise record, and cleans up replaced files.
 */
import { Op } from "sequelize";
import Exercise from "../models/Exercise.js";
import {
  buildStorageKey,
  normalizeExerciseId,
  normalizeSource,
  readImageManifest,
  recordUploadedImage,
} from "../services/imageManifestService.js";
import { isUniqueConstraintError } from "../utils/authHelpers.js";
import {
  cleanupPreviousLocalUpload,
  removeUploadedFile,
  validateUploadedImage,
} from "../utils/fileHelpers.js";

const buildExerciseFilters = (filters = {}) => {
  const conditions = [];

  if (filters.body_part) {
    conditions.push({ body_part: filters.body_part });
  }

  if (filters.target_muscle) {
    conditions.push({ target_muscle: filters.target_muscle });
  }

  if (filters.equipment) {
    conditions.push({ equipment: filters.equipment });
  }

  if (filters.search) {
    const searchValue = `%${filters.search}%`;
    conditions.push({
      [Op.or]: [
        { name: { [Op.like]: searchValue } },
        { body_part: { [Op.like]: searchValue } },
        { target_muscle: { [Op.like]: searchValue } },
        { equipment: { [Op.like]: searchValue } },
      ],
    });
  }

  return conditions.length ? { [Op.and]: conditions } : {};
};

const getSafePagination = (page, limit) => {
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 10));

  return {
    page: safePage,
    limit: safeLimit,
    offset: (safePage - 1) * safeLimit,
  };
};

const allowedSortColumns = [
  "id",
  "name",
  "body_part",
  "target_muscle",
  "equipment",
  "created_at",
];

const parseExerciseId = (rawId) => {
  const id = Number(rawId);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const parseExercisePayload = (body = {}) => {
  const {
    external_id,
    name,
    body_part,
    target_muscle,
    equipment,
    instructions,
    gif_url,
  } = body;

  if (!name || typeof name !== "string" || !name.trim()) {
    return null;
  }

  return {
    external_id: external_id || null,
    name: name.trim(),
    body_part: body_part || null,
    target_muscle: target_muscle || null,
    equipment: equipment || null,
    instructions: instructions || null,
    gif_url: gif_url || null,
  };
};

export const getExercises = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      sortBy = "id",
      order = "DESC",
      body_part,
      target_muscle,
      equipment,
      search,
    } = req.query;

    const where = buildExerciseFilters({
      body_part,
      target_muscle,
      equipment,
      search,
    });
    const pagination = getSafePagination(page, limit);
    const safeSortBy = allowedSortColumns.includes(sortBy) ? sortBy : "id";
    const safeOrder = String(order).toUpperCase() === "ASC" ? "ASC" : "DESC";

    const exercises = await Exercise.findAll({
      where,
      order: [[safeSortBy, safeOrder]],
      limit: pagination.limit,
      offset: pagination.offset,
    });

    const totalExercises = await Exercise.count({ where });
    const totalPages = Math.ceil(totalExercises / pagination.limit);

    return res.status(200).json({
      success: true,
      pagination: {
        currentPage: pagination.page,
        limit: pagination.limit,
        totalExercises,
        totalPages,
        hasNextPage: pagination.page < totalPages,
        hasPreviousPage: pagination.page > 1,
      },
      count: exercises.length,
      data: exercises,
    });
  } catch (error) {
    console.error("Get exercises error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to retrieve exercises.",
    });
  }
};

export const getExercise = async (req, res) => {
  try {
    const id = parseExerciseId(req.params.id);

    if (!id) {
      return res.status(400).json({
        success: false,
        message: "Invalid exercise ID.",
      });
    }

    const exercise = await Exercise.findByPk(id);

    if (!exercise) {
      return res.status(404).json({
        success: false,
        message: "Exercise not found.",
      });
    }

    return res.status(200).json({
      success: true,
      data: exercise,
    });
  } catch (error) {
    console.error("Get exercise error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to retrieve exercise.",
    });
  }
};

export const addExercise = async (req, res) => {
  try {
    const fields = parseExercisePayload(req.body);

    if (!fields) {
      return res.status(400).json({
        success: false,
        message: "Exercise name is required.",
      });
    }

    const createdExercise = await Exercise.create(fields);

    return res.status(201).json({
      success: true,
      message: "Exercise created successfully.",
      data: {
        id: createdExercise.id,
        ...fields,
      },
    });
  } catch (error) {
    console.error("Create exercise error:", error.message);
    if (isUniqueConstraintError(error)) {
      return res.status(409).json({
        success: false,
        message: "An exercise with this external ID already exists.",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to create exercise.",
    });
  }
};

export const editExercise = async (req, res) => {
  try {
    const id = parseExerciseId(req.params.id);

    if (!id) {
      return res.status(400).json({
        success: false,
        message: "Invalid exercise ID.",
      });
    }

    const fields = parseExercisePayload(req.body);

    if (!fields) {
      return res.status(400).json({
        success: false,
        message: "Exercise name is required.",
      });
    }

    const [affectedRows] = await Exercise.update(fields, { where: { id } });

    if (affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Exercise not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Exercise updated successfully.",
    });
  } catch (error) {
    console.error("Update exercise error:", error.message);
    if (isUniqueConstraintError(error)) {
      return res.status(409).json({
        success: false,
        message: "An exercise with this external ID already exists.",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to update exercise.",
    });
  }
};

export const removeExercise = async (req, res) => {
  try {
    const id = parseExerciseId(req.params.id);

    if (!id) {
      return res.status(400).json({
        success: false,
        message: "Invalid exercise ID.",
      });
    }

    const affectedRows = await Exercise.destroy({ where: { id } });

    if (affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Exercise not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Exercise deleted successfully.",
    });
  } catch (error) {
    console.error("Delete exercise error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to delete exercise.",
    });
  }
};

export const getUploadedImagesManifest = async (req, res) => {
  try {
    const manifest = await readImageManifest();
    return res.status(200).json({
      success: true,
      data: manifest,
    });
  } catch (error) {
    console.error("Read image manifest error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to read uploaded images manifest.",
    });
  }
};

export const uploadExerciseImage = async (req, res) => {
  const uploadedFilePath = req.file?.path;

  try {
    const exerciseId = normalizeExerciseId(req.params.id);

    if (!exerciseId) {
      await removeUploadedFile(uploadedFilePath);
      return res.status(400).json({
        success: false,
        message: "Invalid exercise ID.",
      });
    }

    const imageCheck = await validateUploadedImage(
      req,
      "The selected image is empty. Choose another file."
    );
    if (!imageCheck.ok) {
      return res.status(imageCheck.status).json({
        success: false,
        message: imageCheck.message,
      });
    }

    const source = normalizeSource(req.body?.source ?? req.query?.source, exerciseId);
    const storageKey = buildStorageKey(exerciseId, source);
    const imageUrl = `/uploads/${req.file.filename}`;

    let persistedToDatabase = false;
    if (source === "backend" && /^\d+$/.test(exerciseId)) {
      const exercise = await Exercise.findByPk(Number(exerciseId));
      if (!exercise) {
        await removeUploadedFile(uploadedFilePath);
        return res.status(404).json({
          success: false,
          message: "Exercise not found.",
        });
      }

      const previousUrl = exercise.gif_url;
      await exercise.update({ gif_url: imageUrl });
      await cleanupPreviousLocalUpload(previousUrl, req.file.filename);
      persistedToDatabase = true;
    } else if (source === "backend") {
      await removeUploadedFile(uploadedFilePath);
      return res.status(400).json({
        success: false,
        message: "Invalid backend exercise ID.",
      });
    }

    if (!persistedToDatabase) {
      let dbSynced = false;
      try {
        const externalKey = storageKey.slice(0, 100);
        const existing = await Exercise.findOne({ where: { external_id: externalKey } });
        if (existing) {
          const previousUrl = existing.gif_url;
          await existing.update({ gif_url: imageUrl });
          await cleanupPreviousLocalUpload(previousUrl, req.file.filename);
          dbSynced = true;
        } else if (typeof req.body?.name === "string" && req.body.name.trim()) {
          await Exercise.create({
            external_id: externalKey,
            name: req.body.name.trim().slice(0, 150),
            body_part: typeof req.body.bodyPart === "string" ? req.body.bodyPart.trim().slice(0, 100) || null : null,
            target_muscle: typeof req.body.target === "string" ? req.body.target.trim().slice(0, 100) || null : null,
            equipment: typeof req.body.equipment === "string" ? req.body.equipment.trim().slice(0, 100) || null : null,
            gif_url: imageUrl,
          });
          dbSynced = true;
        }
      } catch {
        // Database is not active in local/mock/live mode; fall back to disk manifest.
      }

      const { previousUrl } = await recordUploadedImage({
        exerciseId,
        source,
        storageKey,
        filename: req.file.filename,
      });
      if (!dbSynced) {
        await cleanupPreviousLocalUpload(previousUrl, req.file.filename);
      }
    }

    return res.status(200).json({
      success: true,
      message: "Exercise image uploaded successfully!",
      data: {
        exerciseId,
        source,
        storageKey,
        imageUrl,
        filename: req.file.filename,
      },
    });
  } catch (error) {
    await removeUploadedFile(uploadedFilePath);
    console.error("Image upload failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Image upload failed.",
    });
  }
};
