/**
 * userStateController.js
 *
 * Wires the user-state handlers to a hybrid store: fileAuthStore persists the
 * full state blob (favorites, recents, workout data) to auth-db.json while the
 * profile fields and workout goals are also mirrored into the SQL database
 * (UserProfile / User tables). Falls back silently to the file store when the
 * SQL database is unavailable.
 */
import { User, UserProfile } from "../models/index.js";
import {
  buildUserProfileRow,
  mapProfileRowToClient,
} from "../models/userProfileSchema.js";
import { fileAuthStore } from "../services/fileAuthStore.js";
import {
  createUserStateHandlers,
  extractValidGoalUpdates,
} from "../services/userStateService.js";

const userStateStore = {
  async getUserState(userId) {
    const fileRecord = await fileAuthStore.getUserState(userId);
    try {
      const dbProfile = await UserProfile.findByPk(userId);
      if (dbProfile) {
        return {
          ...(fileRecord || { favorites: [], recentExercises: [], workout: {} }),
          profile: mapProfileRowToClient(dbProfile),
          updatedAt: fileRecord?.updatedAt || dbProfile.updated_at || null,
        };
      }
    } catch {
      // Fallback silently to fileAuthStore when SQL DB is unavailable.
    }
    return fileRecord;
  },

  async saveUserState(userId, nextState) {
    const result = await fileAuthStore.saveUserState(userId, nextState);
    let sqlUser = null;

    try {
      await UserProfile.upsert(
        buildUserProfileRow({
          user_id: userId,
          ...(nextState?.profile || {}),
        })
      );

      const updates = extractValidGoalUpdates(nextState?.workout?.goals);
      if (Object.keys(updates).length > 0) {
        const user = await User.findByPk(userId);
        if (user) {
          await user.update(updates);
          sqlUser = user;
        }
      }
    } catch {
      // Fallback silently to fileAuthStore / req.auth.user when SQL DB is unavailable.
    }

    return {
      record: result.record,
      profile: result.profile,
      user: result.user || sqlUser,
    };
  },
};

export const { getState, saveState } = createUserStateHandlers(userStateStore);
