// HTTP handlers for catalog exercises CRUD and uploaded exercise image management.
import Exercise, { parseExerciseId, parseExercisePayload } from "../models/Exercise.js";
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

export const getExercises = async (req, res) => {
  try {
    const { exercises, pagination } = await Exercise.listPaginated(req.query);
    return res.status(200).json({
      success: true,
      pagination,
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
      return res.status(400).json({ success: false, message: "Invalid exercise ID." });
    }

    const exercise = await Exercise.findByPk(id);
    if (!exercise) {
      return res.status(404).json({ success: false, message: "Exercise not found." });
    }

    return res.status(200).json({ success: true, data: exercise });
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
      return res.status(400).json({ success: false, message: "Exercise name is required." });
    }

    const createdExercise = await Exercise.create(fields);
    return res.status(201).json({
      success: true,
      message: "Exercise created successfully.",
      data: { id: createdExercise.id, ...fields },
    });
  } catch (error) {
    console.error("Create exercise error:", error.message);
    if (isUniqueConstraintError(error)) {
      return res.status(409).json({
        success: false,
        message: "An exercise with this external ID already exists.",
      });
    }
    return res.status(500).json({ success: false, message: "Failed to create exercise." });
  }
};

export const editExercise = async (req, res) => {
  try {
    const id = parseExerciseId(req.params.id);
    if (!id) {
      return res.status(400).json({ success: false, message: "Invalid exercise ID." });
    }

    const fields = parseExercisePayload(req.body);
    if (!fields) {
      return res.status(400).json({ success: false, message: "Exercise name is required." });
    }

    const [affectedRows] = await Exercise.update(fields, { where: { id } });
    if (affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Exercise not found." });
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
    return res.status(500).json({ success: false, message: "Failed to update exercise." });
  }
};

export const removeExercise = async (req, res) => {
  try {
    const id = parseExerciseId(req.params.id);
    if (!id) {
      return res.status(400).json({ success: false, message: "Invalid exercise ID." });
    }

    const affectedRows = await Exercise.destroy({ where: { id } });
    if (affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Exercise not found." });
    }

    return res.status(200).json({
      success: true,
      message: "Exercise deleted successfully.",
    });
  } catch (error) {
    console.error("Delete exercise error:", error.message);
    return res.status(500).json({ success: false, message: "Failed to delete exercise." });
  }
};

export const getUploadedImagesManifest = async (req, res) => {
  try {
    const manifest = await readImageManifest();
    return res.status(200).json({ success: true, data: manifest });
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
      return res.status(400).json({ success: false, message: "Invalid exercise ID." });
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

    if (source === "backend") {
      if (!/^\d+$/.test(exerciseId)) {
        await removeUploadedFile(uploadedFilePath);
        return res.status(400).json({ success: false, message: "Invalid backend exercise ID." });
      }
      const exercise = await Exercise.findByPk(Number(exerciseId));
      if (!exercise) {
        await removeUploadedFile(uploadedFilePath);
        return res.status(404).json({ success: false, message: "Exercise not found." });
      }

      const previousUrl = exercise.gif_url;
      await exercise.update({ gif_url: imageUrl });
      await cleanupPreviousLocalUpload(previousUrl, req.file.filename);
    } else {
      const dbSynced = await Exercise.syncExternalImage({
        storageKey,
        imageUrl,
        filename: req.file.filename,
        metadata: req.body,
      });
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
    return res.status(500).json({ success: false, message: "Image upload failed." });
  }
};
