// HTTP handlers for catalog exercises CRUD and uploaded exercise image management.
import Exercise, { parseExerciseId, parseExercisePayload } from "../models/Exercise.js";
import {
  buildStorageKey,
  normalizeExerciseId,
  normalizeSource,
  readImageManifest,
  recordUploadedImage,
} from "../services/imageManifestService.js";
import { asyncHandler, fail } from "../utils/authHelpers.js";
import {
  cleanupPreviousLocalUpload,
  removeUploadedFile,
  validateUploadedImage,
} from "../utils/fileHelpers.js";

export const getExercises = asyncHandler("Failed to retrieve exercises.", async (req, res) => {
  const { exercises, pagination } = await Exercise.listPaginated(req.query);
  return res.status(200).json({
    success: true,
    pagination,
    count: exercises.length,
    data: exercises,
  });
});

export const getExercise = asyncHandler("Failed to retrieve exercise.", async (req, res) => {
  const id = parseExerciseId(req.params.id);
  if (!id) return fail(res, 400, "Invalid exercise ID.");

  const exercise = await Exercise.findByPk(id);
  if (!exercise) return fail(res, 404, "Exercise not found.");

  return res.status(200).json({ success: true, data: exercise });
});

export const addExercise = asyncHandler(
  "Failed to create exercise.",
  async (req, res) => {
    const fields = parseExercisePayload(req.body);
    if (!fields) return fail(res, 400, "Exercise name is required.");

    const createdExercise = await Exercise.create(fields);
    return res.status(201).json({
      success: true,
      message: "Exercise created successfully.",
      data: { id: createdExercise.id, ...fields },
    });
  },
  { conflictMessage: "An exercise with this external ID already exists." }
);

export const editExercise = asyncHandler(
  "Failed to update exercise.",
  async (req, res) => {
    const id = parseExerciseId(req.params.id);
    if (!id) return fail(res, 400, "Invalid exercise ID.");

    const fields = parseExercisePayload(req.body);
    if (!fields) return fail(res, 400, "Exercise name is required.");

    const [affectedRows] = await Exercise.update(fields, { where: { id } });
    if (affectedRows === 0) return fail(res, 404, "Exercise not found.");

    return res.status(200).json({ success: true, message: "Exercise updated successfully." });
  },
  { conflictMessage: "An exercise with this external ID already exists." }
);

export const removeExercise = asyncHandler("Failed to delete exercise.", async (req, res) => {
  const id = parseExerciseId(req.params.id);
  if (!id) return fail(res, 400, "Invalid exercise ID.");

  const affectedRows = await Exercise.destroy({ where: { id } });
  if (affectedRows === 0) return fail(res, 404, "Exercise not found.");

  return res.status(200).json({ success: true, message: "Exercise deleted successfully." });
});

export const getUploadedImagesManifest = asyncHandler(
  "Failed to read uploaded images manifest.",
  async (req, res) => {
    return res.status(200).json({ success: true, data: await readImageManifest() });
  }
);

export const uploadExerciseImage = asyncHandler("Image upload failed.", async (req, res) => {
  const uploadedFilePath = req.file?.path;
  try {
    const exerciseId = normalizeExerciseId(req.params.id);
    if (!exerciseId) {
      await removeUploadedFile(uploadedFilePath);
      return fail(res, 400, "Invalid exercise ID.");
    }

    const imageCheck = await validateUploadedImage(
      req,
      "The selected image is empty. Choose another file."
    );
    if (!imageCheck.ok) return fail(res, imageCheck.status, imageCheck.message);

    const source = normalizeSource(req.body?.source ?? req.query?.source, exerciseId);
    const storageKey = buildStorageKey(exerciseId, source);
    const imageUrl = `/uploads/${req.file.filename}`;

    if (source === "backend") {
      if (!/^\d+$/.test(exerciseId)) {
        await removeUploadedFile(uploadedFilePath);
        return fail(res, 400, "Invalid backend exercise ID.");
      }
      const exercise = await Exercise.findByPk(Number(exerciseId));
      if (!exercise) {
        await removeUploadedFile(uploadedFilePath);
        return fail(res, 404, "Exercise not found.");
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
      if (!dbSynced) await cleanupPreviousLocalUpload(previousUrl, req.file.filename);
    }

    return res.status(200).json({
      success: true,
      message: "Exercise image uploaded successfully!",
      data: { exerciseId, source, storageKey, imageUrl, filename: req.file.filename },
    });
  } catch (error) {
    await removeUploadedFile(uploadedFilePath);
    throw error;
  }
});
