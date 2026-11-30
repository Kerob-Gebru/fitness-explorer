import { apiRequest, resolveBackendMediaUrl } from './apiClient.js'

const AUTH_OPTIONS = {
  networkErrorMessage: 'Could not connect to the authentication server.',
  timeoutErrorMessage: 'Authentication request timed out. Please try again.',
  notFoundMessage: 'Authentication endpoint not found (404). Verify the server is running and up to date.',
  fallbackErrorMessage: 'Authentication request failed',
}

function authRequest(path, options = {}) {
  return apiRequest(path, { ...AUTH_OPTIONS, ...options })
}

export function registerAccount({ displayName, email, password }) {
  return authRequest('/auth/register', {
    method: 'POST',
    body: { displayName, email, password },
  })
}

export function loginAccount({ email, password }) {
  return authRequest('/auth/login', {
    method: 'POST',
    body: { email, password },
  })
}

export function refreshAuthSession({ refreshToken = '' } = {}) {
  return authRequest('/auth/refresh', {
    method: 'POST',
    body: refreshToken ? { refreshToken } : {},
  })
}

export function restoreAuthSession() {
  return authRequest('/auth/restore', {
    method: 'POST',
    body: {},
  })
}

export function logoutAccount({ refreshToken = '', accessToken = '' } = {}) {
  return authRequest('/auth/logout', {
    method: 'POST',
    accessToken,
    body: refreshToken ? { refreshToken } : {},
  })
}

export function listAuthSessions({ accessToken }) {
  return authRequest('/auth/sessions', {
    method: 'GET',
    accessToken,
  })
}

export function revokeAuthSession({ sessionId, accessToken }) {
  return authRequest(`/auth/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    accessToken,
  })
}

export function logoutAllAuthSessions({ accessToken }) {
  return authRequest('/auth/logout-all', {
    method: 'POST',
    accessToken,
    body: {},
  })
}

export function updateAuthProfile({ accessToken, displayName, email }) {
  return authRequest('/auth/profile', {
    method: 'PATCH',
    accessToken,
    body: { displayName, email },
  })
}

export function changeAccountPassword({ accessToken, currentPassword, newPassword }) {
  return authRequest('/auth/change-password', {
    method: 'POST',
    accessToken,
    body: { currentPassword, newPassword },
  })
}

export function uploadProfileAvatar({ accessToken, file }) {
  const formData = new FormData()
  formData.append('image', file)

  return apiRequest('/auth/avatar', {
    method: 'POST',
    accessToken,
    body: formData,
    networkErrorMessage: 'Could not connect to upload profile photo.',
    timeoutErrorMessage: 'Photo upload timed out. Please try again.',
    fallbackErrorMessage: 'Photo upload failed',
  })
}

export function removeProfileAvatar({ accessToken }) {
  return authRequest('/auth/avatar', {
    method: 'DELETE',
    accessToken,
  })
}

export function resolveAuthMediaUrl(pathOrUrl) {
  return resolveBackendMediaUrl(pathOrUrl)
}
