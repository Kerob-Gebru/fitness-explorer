import { useEffect, useId, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import StudioFigureStage from '../features/home3d/StudioFigureStage.jsx'
import { getZoneLabel } from '../features/home3d/studioZoneMapping.js'
import { useAuthStore } from '../features/auth/useAuthStore.js'
import useDocumentTitle from '../hooks/useDocumentTitle.js'

const MODE_PATHS = {
  login: '/login',
  register: '/register',
  forgot: '/forgot-password',
  reset: '/reset-password',
}

export default function LoginPage({ initialMode = 'login' }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const {
    user,
    loading,
    error,
    signIn,
    register,
    requestPasswordReset,
    resetPassword,
    clearError,
  } = useAuthStore()

  const searchMode = searchParams.get('mode')
  const mode =
    location.pathname === '/register' || searchMode === 'register'
      ? 'register'
      : location.pathname === '/forgot-password' || searchMode === 'forgot'
        ? 'forgot'
        : location.pathname === '/reset-password' || searchMode === 'reset'
          ? 'reset'
          : initialMode

  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState(() => searchParams.get('email') || '')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [resetCode, setResetCode] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [localError, setLocalError] = useState('')
  const [notice, setNotice] = useState('')
  const [previewResetCode, setPreviewResetCode] = useState('')
  const [previewExpiresMinutes, setPreviewExpiresMinutes] = useState(15)
  const [previewZone, setPreviewZone] = useState('chest')

  const pageTitle = user
    ? 'My Profile'
    : mode === 'register'
      ? 'Create account'
      : mode === 'forgot' || mode === 'reset'
        ? 'Reset password'
        : 'Sign in'

  useDocumentTitle(pageTitle)

  const displayNameId = useId()
  const emailId = useId()
  const passwordId = useId()
  const confirmPasswordId = useId()
  const resetCodeId = useId()

  useEffect(() => () => clearError(), [clearError])

  function switchMode(nextMode, { clearNotice = true } = {}) {
    setLocalError('')
    if (clearNotice) {
      setNotice('')
      setPreviewResetCode('')
    }
    clearError()
    navigate(MODE_PATHS[nextMode] || '/login', { replace: true })
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setLocalError('')
    setNotice('')
    clearError()

    const trimmedEmail = email.trim()

    if (mode === 'forgot') {
      if (!trimmedEmail || !trimmedEmail.includes('@')) {
        setLocalError('Please enter a valid email address.')
        return
      }
      const response = await requestPasswordReset({ email: trimmedEmail })
      if (response?.success) {
        setPreviewResetCode(response.data?.previewResetCode || '')
        setPreviewExpiresMinutes(response.data?.expiresInMinutes || 15)
        setNotice(
          response.message ||
            'If an account exists for that email, a 6-digit reset code has been prepared.'
        )
        setResetCode('')
        setPassword('')
        setConfirmPassword('')
        switchMode('reset', { clearNotice: false })
      }
      return
    }

    if (mode === 'reset') {
      const cleanCode = resetCode.trim().replace(/\s+/g, '')
      if (!trimmedEmail || !trimmedEmail.includes('@')) {
        setLocalError('Please enter a valid email address.')
        return
      }
      if (!cleanCode) {
        setLocalError('Please enter the 6-digit reset code.')
        return
      }
      if (password.length < 8) {
        setLocalError('New password must be at least 8 characters.')
        return
      }
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match.')
        return
      }

      const response = await resetPassword({
        email: trimmedEmail,
        code: cleanCode,
        newPassword: password,
      })
      if (response?.success) {
        setPassword('')
        setConfirmPassword('')
        setResetCode('')
        setPreviewResetCode('')
        setNotice(response.message || 'Password updated. You can now sign in.')
        switchMode('login', { clearNotice: false })
      }
      return
    }

    if (mode === 'register' && displayName.trim().length < 2) {
      setLocalError('Display name must be at least 2 characters.')
      return
    }
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setLocalError('Please enter a valid email address.')
      return
    }
    if (password.length < 8) {
      setLocalError('Password must be at least 8 characters.')
      return
    }

    const result =
      mode === 'register'
        ? await register({ displayName: displayName.trim(), email: trimmedEmail, password })
        : await signIn({ email: trimmedEmail, password })

    if (result?.user) {
      setPassword('')
      navigate('/profile', { replace: true })
    }
  }

  const displayedError = localError || error

  if (user) {
    return <Navigate to="/profile" replace />
  }

  return (
    <div className="login-page">
      <div className="login-split-layout">
        <section className="login-panel" aria-labelledby="login-heading">
          <div className="login-panel__top">
            <p className="eyebrow">
              {mode === 'forgot'
                ? 'ACCOUNT RECOVERY'
                : mode === 'reset'
                  ? 'SET NEW PASSWORD'
                  : 'MEMBER ACCESS'}
            </p>
            <h1 id="login-heading" className="display">
              {mode === 'login' ? (
                <>Sign <em>in.</em></>
              ) : mode === 'register' ? (
                <>Create <em>account.</em></>
              ) : mode === 'forgot' ? (
                <>Reset <em>password.</em></>
              ) : (
                <>New <em>password.</em></>
              )}
            </h1>
            <p className="muted">
              {mode === 'login'
                ? 'Access your Fitness Explorer profile, body metrics, and synced workout plans.'
                : mode === 'register'
                  ? 'Create your training profile to save favorites, workout plans, and metrics across sessions.'
                  : mode === 'forgot'
                    ? 'Enter your account email address to request a 6-digit password reset code.'
                    : 'Enter your verification code and choose a new password (at least 8 characters).'}
            </p>
          </div>

          <div className="login-mode-switch" role="tablist" aria-label="Authentication mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={mode === 'login' ? 'login-mode-tab is-active' : 'login-mode-tab'}
              onClick={() => switchMode('login')}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              className={mode === 'register' ? 'login-mode-tab is-active' : 'login-mode-tab'}
              onClick={() => switchMode('register')}
            >
              Create account
            </button>
          </div>

          {notice && (
            <div className="login-alert login-alert--ok" role="status">
              <p className="login-alert__text">{notice}</p>
              {mode === 'reset' && previewResetCode && (
                <p className="login-alert__preview">
                  <span>
                    Preview mode code: <strong>{previewResetCode}</strong> (expires in{' '}
                    {previewExpiresMinutes} min)
                  </span>
                  <button
                    type="button"
                    className="login-preview-fill"
                    onClick={() => setResetCode(previewResetCode)}
                  >
                    Use code
                  </button>
                </p>
              )}
            </div>
          )}

          {displayedError && (
            <p className="login-alert login-alert--error" role="alert">
              {displayedError}
            </p>
          )}

          <form className="login-form" onSubmit={handleSubmit} noValidate>
            {mode === 'register' && (
              <div className="login-field">
                <label htmlFor={displayNameId}>Display name</label>
                <input
                  id={displayNameId}
                  type="text"
                  className="input"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="Alex Mercer"
                  autoComplete="name"
                  required
                  minLength={2}
                  maxLength={80}
                />
              </div>
            )}

            <div className="login-field">
              <label htmlFor={emailId}>Email address</label>
              <input
                id={emailId}
                type="email"
                className="input"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="athlete@fitnessexplorer.app"
                autoComplete="email"
                required
                maxLength={254}
              />
            </div>

            {mode === 'reset' && (
              <div className="login-field">
                <label htmlFor={resetCodeId}>6-digit reset code</label>
                <input
                  id={resetCodeId}
                  type="text"
                  inputMode="numeric"
                  className="input"
                  value={resetCode}
                  onChange={(event) => setResetCode(event.target.value)}
                  placeholder="123456"
                  autoComplete="one-time-code"
                  required
                  maxLength={12}
                />
              </div>
            )}

            {mode !== 'forgot' && (
              <div className="login-field">
                <div className="login-field__head">
                  <label htmlFor={passwordId}>
                    {mode === 'reset' ? 'New password' : 'Password'}
                  </label>
                  {mode === 'login' && (
                    <Link
                      to="/forgot-password"
                      className="login-forgot-link"
                      onClick={() => {
                        setLocalError('')
                        setNotice('')
                        clearError()
                      }}
                    >
                      Forgot password?
                    </Link>
                  )}
                </div>
                <div className="login-password-wrap">
                  <input
                    id={passwordId}
                    type={showPassword ? 'text' : 'password'}
                    className="input"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="At least 8 characters"
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    required
                    minLength={8}
                    maxLength={128}
                  />
                  <button
                    type="button"
                    className="login-password-toggle"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>
            )}

            {mode === 'reset' && (
              <div className="login-field">
                <label htmlFor={confirmPasswordId}>Confirm new password</label>
                <input
                  id={confirmPasswordId}
                  type={showPassword ? 'text' : 'password'}
                  className="input"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="Re-enter your new password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={128}
                />
              </div>
            )}

            <div className="login-form__actions">
              <button type="submit" className="btn btn--primary glint" disabled={loading}>
                <span className="glint__label">
                  {loading
                    ? mode === 'login'
                      ? 'Signing in...'
                      : mode === 'register'
                        ? 'Creating account...'
                        : mode === 'forgot'
                          ? 'Sending code...'
                          : 'Resetting password...'
                    : mode === 'login'
                      ? 'Sign in'
                      : mode === 'register'
                        ? 'Create account'
                        : mode === 'forgot'
                          ? 'Send reset code'
                          : 'Reset password'}
                </span>
              </button>

              {mode === 'forgot' && (
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => switchMode('login')}
                >
                  Back to sign in
                </button>
              )}

              {mode === 'reset' && (
                <>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => switchMode('forgot')}
                  >
                    Request new code
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => switchMode('login')}
                  >
                    Back to sign in
                  </button>
                </>
              )}

              {(mode === 'login' || mode === 'register') && (
                <Link to="/explore" className="btn btn--ghost">
                  Browse as guest
                </Link>
              )}
            </div>
          </form>
        </section>

        <div className="login-stage-rail">
          <StudioFigureStage
            eyebrow="STUDIO PREVIEW"
            title={<>Train with <em>focus.</em></>}
            subtitle={`Inspect ${getZoneLabel(previewZone)} anatomy or select any muscle zone to jump straight into exercises.`}
            selectedZone={previewZone}
            cameraFocusZone={previewZone}
            onSelectZone={(zoneId) => setPreviewZone(zoneId)}
            onClearSelection={() => setPreviewZone('chest')}
            sticky={false}
            compactHeight
            footer={
              <div className="studio-stage__footer-row">
                <p className="studio-stage__footer-note">
                  Sessions issue short-lived bearer tokens paired with rotating auth_sessions refresh hashes.
                </p>
                <Link to="/explore" className="studio-stage__footer-link">
                  Explore {getZoneLabel(previewZone)} →
                </Link>
              </div>
            }
          />
        </div>
      </div>
    </div>
  )
}
