function resolveApiBaseUrl(rawValue) {
  const trimmed = (rawValue || '/api').trim()
  if (!trimmed || trimmed === '/') return '/api'

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (!parsed.pathname || parsed.pathname === '/') {
        parsed.pathname = '/api'
      }
      return parsed.toString().replace(/\/+$/, '')
    } catch {
      return trimmed.replace(/\/+$/, '')
    }
  }

  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
}

export const API_BASE_URL = resolveApiBaseUrl(import.meta.env?.VITE_BACKEND_API_URL)

const DEFAULT_TIMEOUT_MS = 15000

export function resolveBackendMediaUrl(pathOrUrl) {
  if (typeof pathOrUrl !== 'string' || !pathOrUrl.trim()) return ''
  const value = pathOrUrl.trim()
  if (/^https?:\/\//i.test(value)) return value

  try {
    if (/^https?:\/\//i.test(API_BASE_URL)) {
      return new URL(value, API_BASE_URL).toString()
    }
    if (typeof window !== 'undefined' && window.location?.origin) {
      return new URL(value, window.location.origin).toString()
    }
    return value
  } catch {
    return value
  }
}

export async function apiRequest(
  path,
  {
    method = 'GET',
    body = null,
    accessToken = '',
    keepalive = false,
    credentials = 'include',
    timeoutMs = DEFAULT_TIMEOUT_MS,
    networkErrorMessage = 'Could not connect to the backend server.',
    timeoutErrorMessage = 'Request timed out. Please try again.',
    notFoundMessage = '',
    fallbackErrorMessage = 'Request failed',
    createError = (message, status) => {
      const error = new Error(message)
      error.status = status
      return error
    },
    returnEnvelope = false,
  } = {},
) {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData
  const headers = { Accept: 'application/json' }
  if (body !== null && !isFormData) {
    headers['Content-Type'] = 'application/json'
  }
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`
  }

  const shouldUseTimeout = !keepalive && timeoutMs > 0 && typeof AbortController !== 'undefined'
  const controller = shouldUseTimeout ? new AbortController() : null
  const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null

  let response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers,
      credentials,
      keepalive: Boolean(keepalive),
      body: body === null ? undefined : isFormData ? body : JSON.stringify(body),
      signal: controller?.signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(timeoutErrorMessage, { cause: error })
    }
    throw createError(networkErrorMessage, undefined, error)
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId)
  }

  let payload = null
  try {
    payload = await response.json()
  } catch {
    // Non-JSON error response handled below.
  }

  if (!response.ok || !payload?.success) {
    const message =
      response.status === 404 && notFoundMessage
        ? notFoundMessage
        : payload?.message || `${fallbackErrorMessage} (${response.status}).`
    throw createError(message, response.status)
  }

  return returnEnvelope ? payload : payload.data
}
