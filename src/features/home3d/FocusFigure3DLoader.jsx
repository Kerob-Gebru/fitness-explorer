import { lazy, Suspense, useEffect } from 'react'

function FailedScene({ onFailure }) {
  useEffect(() => {
    onFailure?.()
  }, [onFailure])

  return null
}

const LazyFocusFigure3D = lazy(() =>
  import('./FocusFigure3D.jsx').catch((error) => {
    console.warn('Unable to load 3D figure scene, using 2D fallback.', error)
    return { default: FailedScene }
  })
)

export default function FocusFigure3DLoader({ fallback, ...sceneProps }) {
  return (
    <Suspense fallback={fallback}>
      <LazyFocusFigure3D {...sceneProps} />
    </Suspense>
  )
}
