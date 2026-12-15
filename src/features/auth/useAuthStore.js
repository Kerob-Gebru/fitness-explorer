import { create } from 'zustand'
import {
  changeAccountPassword,
  confirmPasswordReset,
  loginAccount,
  logoutAccount,
  refreshAuthSession,
  registerAccount,
  removeProfileAvatar,
  requestPasswordReset,
  restoreAuthSession,
  updateAuthProfile,
  uploadProfileAvatar,
} from '../../services/authApi.js'
import { useProfileStore } from './useProfileStore.js'
import {
  cancelPendingUserStateSync,
  flushUserStateSync,
  hydrateUserState,
  resetLocalUserState,
} from './userStateSync.js'

let restorePromise = null
let hasAttemptedRestore = false
let rotatePromise = null

const EMPTY_AUTH_STATE = {
  user: null,
  session: null,
  accessToken: '',
  refreshToken: '',
}

function applyAuthPayload(set, get, data, { extra = {} } = {}) {
  set({
    user: data.user,
    session: data.session,
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    schemaMetadata: data.schema || get().schemaMetadata,
    profileSchemaMetadata: data.profileSchema || get().profileSchemaMetadata,
    error: '',
    ...extra,
  })
}

// Access and refresh tokens remain in JavaScript memory while the HttpOnly
// refresh cookie preserves authentication across page refreshes and server restarts.
export const useAuthStore = create((set, get) => ({
  ...EMPTY_AUTH_STATE,
  schemaMetadata: null,
  profileSchemaMetadata: null,
  loading: false,
  restoring: true,
  error: '',

  clearError() {
    set({ error: '' })
  },

  setUser(user) {
    if (user) set({ user })
  },

  async restoreSession() {
    if (get().accessToken) {
      set({ restoring: false })
      return null
    }
    if (hasAttemptedRestore && !restorePromise) {
      set({ restoring: false })
      return null
    }
    if (restorePromise) return restorePromise

    hasAttemptedRestore = true
    set({ restoring: true })
    restorePromise = (async () => {
      try {
        const data = await restoreAuthSession()
        if (!data?.authenticated) {
          set({ restoring: false })
          return null
        }

        applyAuthPayload(set, get, data, { extra: { restoring: false } })
        await hydrateUserState({
          accessToken: data.accessToken,
          userId: data.user?.id ?? null,
          mergeLocal: false,
          onUserUpdate: (updatedUser) => set({ user: updatedUser }),
        })

        return data
      } catch {
        set({ restoring: false })
        return null
      } finally {
        restorePromise = null
      }
    })()

    return restorePromise
  },

  async signIn({ email, password }) {
    set({ loading: true, error: '' })
    try {
      const data = await loginAccount({ email, password })
      applyAuthPayload(set, get, data, {
        extra: { loading: false, restoring: false },
      })
      await hydrateUserState({
        accessToken: data.accessToken,
        userId: data.user?.id ?? null,
        mergeLocal: true,
        onUserUpdate: (updatedUser) => set({ user: updatedUser }),
      })
      return data
    } catch (error) {
      set({ loading: false, error: error.message || 'Sign in failed.' })
      return null
    }
  },

  async register({ displayName, email, password }) {
    set({ loading: true, error: '' })
    try {
      const data = await registerAccount({ displayName, email, password })
      applyAuthPayload(set, get, data, {
        extra: { loading: false, restoring: false },
      })
      await hydrateUserState({
        accessToken: data.accessToken,
        userId: data.user?.id ?? null,
        mergeLocal: true,
        onUserUpdate: (updatedUser) => set({ user: updatedUser }),
      })
      return data
    } catch (error) {
      set({ loading: false, error: error.message || 'Account creation failed.' })
      return null
    }
  },

  async requestPasswordReset({ email }) {
    set({ loading: true, error: '' })
    try {
      const response = await requestPasswordReset({ email })
      set({ loading: false, error: '' })
      return response
    } catch (error) {
      set({ loading: false, error: error.message || 'Failed to request password reset.' })
      return null
    }
  },

  async resetPassword({ email, code, newPassword }) {
    set({ loading: true, error: '' })
    try {
      const response = await confirmPasswordReset({ email, code, newPassword })
      set({ loading: false, error: '' })
      return response
    } catch (error) {
      set({ loading: false, error: error.message || 'Failed to reset password.' })
      return null
    }
  },

  async updateProfileDetails({ displayName, email }) {
    const { accessToken } = get()
    if (!accessToken) return null
    set({ loading: true, error: '' })
    try {
      const data = await updateAuthProfile({ accessToken, displayName, email })
      set({
        ...(data?.user ? { user: data.user, error: '' } : {}),
        loading: false,
      })
      return data
    } catch (error) {
      set({ loading: false, error: error.message || 'Failed to update profile.' })
      return null
    }
  },

  async changePassword({ currentPassword, newPassword }) {
    const { accessToken } = get()
    if (!accessToken) return false
    set({ loading: true, error: '' })
    try {
      await changeAccountPassword({ accessToken, currentPassword, newPassword })
      set({ loading: false, error: '' })
      return true
    } catch (error) {
      set({ loading: false, error: error.message || 'Failed to update password.' })
      return false
    }
  },

  async uploadAvatar(file) {
    const { accessToken } = get()
    if (!accessToken || !file) return null
    set({ loading: true, error: '' })
    try {
      const data = await uploadProfileAvatar({ accessToken, file })
      if (data?.avatarUrl) {
        useProfileStore.getState().updateProfile({ avatarUrl: data.avatarUrl })
      }
      set({
        ...(data?.user ? { user: data.user, error: '' } : {}),
        loading: false,
      })
      return data
    } catch (error) {
      set({ loading: false, error: error.message || 'Failed to upload profile photo.' })
      return null
    }
  },

  async removeAvatar() {
    const { accessToken } = get()
    if (!accessToken) return false
    set({ loading: true, error: '' })
    try {
      const data = await removeProfileAvatar({ accessToken })
      useProfileStore.getState().updateProfile({ avatarUrl: '' })
      set({
        ...(data?.user ? { user: data.user, error: '' } : {}),
        loading: false,
      })
      return true
    } catch (error) {
      set({ loading: false, error: error.message || 'Failed to remove profile photo.' })
      return false
    }
  },

  async rotateSession() {
    if (rotatePromise) return rotatePromise
    const { refreshToken } = get()
    set({ loading: true, error: '' })
    rotatePromise = (async () => {
      try {
        const data = await refreshAuthSession({ refreshToken })
        applyAuthPayload(set, get, data, { extra: { loading: false } })
        return data
      } catch (error) {
        cancelPendingUserStateSync()
        set({
          ...EMPTY_AUTH_STATE,
          loading: false,
          error: error.message || 'Session rotation failed.',
        })
        return null
      } finally {
        rotatePromise = null
      }
    })()
    return rotatePromise
  },

  async signOut() {
    const { refreshToken, accessToken } = get()
    set({ loading: true, error: '' })
    try {
      if (accessToken) {
        await flushUserStateSync({ accessToken })
      }
      await logoutAccount({ refreshToken, accessToken })
    } catch {
      // Always clear in-memory session even if server already expired it.
    } finally {
      resetLocalUserState()
      set({ ...EMPTY_AUTH_STATE, loading: false, error: '' })
    }
  },
}))
