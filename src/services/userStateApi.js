/**
 * userStateApi.js
 *
 * Thin client for the backend user-state sync endpoints (/api/user-state).
 * Delegates to the shared apiClient for base-URL resolution, bearer auth, JSON
 * handling, timeouts, and keepalive support, adding user-state-specific error
 * messages.
 */
import { apiRequest } from './apiClient.js'

function userStateRequest(path, options = {}) {
  return apiRequest(path, {
    networkErrorMessage: 'Could not connect to the backend to sync saved data.',
    timeoutErrorMessage: 'User data request timed out.',
    fallbackErrorMessage: 'User data request failed',
    ...options,
  })
}

export function fetchUserState({ accessToken }) {
  return userStateRequest('/user-state', {
    method: 'GET',
    accessToken,
  })
}

export function saveUserState({ accessToken, state, keepalive = false }) {
  return userStateRequest('/user-state', {
    method: 'PUT',
    accessToken,
    body: state,
    keepalive,
  })
}
