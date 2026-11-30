/**
 * uploadController.js
 *
 * Exercise image upload handlers. Serves the uploaded-images manifest, and
 * handles POST /exercises/:id/upload: validates the exercise ID and uploaded
 * image, stores the file, records it in the image manifest, updates the
 * exercise record, and cleans up replaced files.
 */
import Exercise from "../models/Exercise.js";
import {
  buildStorageKey,
  normalizeExerciseId,
  normalizeSource,
  readImageManifest,
  recordUploadedImage,
} from "../services/imageManifestService.js";
import {
  cleanupPreviousLocalUpload,
  removeUploadedFile,
  validateUploadedImage,
} from "../utils/fileHelpers.js";

export { readImageManifest };

export async function getUploadedImagesManifest(req, res) {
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
}

export async function uploadExerciseImage(req, res) {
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
}
