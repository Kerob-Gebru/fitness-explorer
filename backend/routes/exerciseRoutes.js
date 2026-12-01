/**
 * exerciseRoutes.js
 *
 * Exercise API routes mounted at /api/exercises: CRUD for exercises, the
 * uploaded-images manifest, and image upload per exercise via Multer.
 */
import express from "express";
import {
  addExercise,
  editExercise,
  getExercise,
  getExercises,
  getUploadedImagesManifest,
  removeExercise,
  uploadExerciseImage,
} from "../controllers/exerciseController.js";
import { upload } from "../middleware/uploadMiddleware.js";

export const exerciseRoutes = express.Router();

exerciseRoutes.get("/uploads/manifest", getUploadedImagesManifest);
exerciseRoutes.get("/", getExercises);
exerciseRoutes.post("/", addExercise);
exerciseRoutes.post("/:id/upload", upload.single("image"), uploadExerciseImage);
exerciseRoutes.get("/:id", getExercise);
exerciseRoutes.put("/:id", editExercise);
exerciseRoutes.delete("/:id", removeExercise);
