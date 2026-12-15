import assert from 'node:assert/strict'
import test from 'node:test'

function installMockStorage() {
  const originalWindow = globalThis.window
  const values = new Map()
  const storage = {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  }
  globalThis.window = { localStorage: storage }
  return {
    storage,
    restore: () => {
      if (originalWindow === undefined) delete globalThis.window
      else globalThis.window = originalWindow
    },
  }
}

test('resetLocalUserState clears favorites, recent, workout history/plans, and profile', async () => {
  const env = installMockStorage()
  try {
    const sync = await import('./userStateSync.js')
    const { useFavoritesStore } = await import('../favorites/useFavoritesStore.js')
    const { useRecentStore } = await import('../recent/useRecentStore.js')
    const { useWorkoutStore } = await import('../workout/useWorkoutStore.js')
    const { useProfileStore } = await import('./useProfileStore.js')

    sync.setLocalStateOwner('1')
    useFavoritesStore.getState().addFavorite({ id: 'ex-1', name: 'Push Up', bodyPart: 'chest' })
    useRecentStore.getState().rememberExercise({ id: 'ex-1', name: 'Push Up' })
    useProfileStore.getState().updateProfile({ firstName: 'Alex', bio: 'Sprinter' })
    useWorkoutStore.getState().savePlan({
      id: 'plan-1',
      name: 'Upper Push',
      exercises: [{ id: 'ex-1', name: 'Push Up', config: { sets: 3, reps: 12, rest: 60 } }],
    })
    useWorkoutStore.getState().replaceWorkoutState({
      plans: useWorkoutStore.getState().plans,
      history: [
        {
          id: 'hist-1',
          name: 'Upper Push',
          status: 'completed',
          startedAt: '2026-12-10T10:00:00.000Z',
          completedAt: '2026-12-10T10:30:00.000Z',
          durationSeconds: 1800,
          exercises: [{ id: 'ex-1', name: 'Push Up', status: 'completed', sets: [{ reps: 12, completed: true }] }],
        },
      ],
    })

    sync.resetLocalUserState()

    assert.deepEqual(useFavoritesStore.getState().favorites, [])
    assert.deepEqual(useRecentStore.getState().exercises, [])
    assert.deepEqual(useWorkoutStore.getState().plans, [])
    assert.deepEqual(useWorkoutStore.getState().history, [])
    assert.deepEqual(useWorkoutStore.getState().exercises, [])
    assert.equal(useProfileStore.getState().profile.firstName, '')
    assert.equal(sync.getLocalStateOwner(), 'guest')
  } finally {
    env.restore()
  }
})

test('hydrateUserState does not leak Account A or legacy local data into Account B', async () => {
  const env = installMockStorage()
  try {
    const sync = await import('./userStateSync.js')
    const { useFavoritesStore } = await import('../favorites/useFavoritesStore.js')
    const { useWorkoutStore } = await import('../workout/useWorkoutStore.js')

    sync.resetLocalUserState()

    // Simulate Account A's leftovers still sitting in localStorage (or legacy unowned storage)
    for (const owner of ['1', 'legacy']) {
      useFavoritesStore.getState().addFavorite({ id: 'ex-99', name: 'Deadlift', bodyPart: 'back' })
      useWorkoutStore.getState().replaceWorkoutState({
        plans: [
          {
            id: 'plan-a',
            name: 'Account A Split',
            exercises: [{ id: 'ex-99', name: 'Deadlift', config: { sets: 3, reps: 5, rest: 90 } }],
          },
        ],
        history: [
          {
            id: 'sess-a',
            name: 'Account A Session',
            status: 'completed',
            startedAt: '2026-12-11T10:00:00.000Z',
            completedAt: '2026-12-11T10:25:00.000Z',
            durationSeconds: 1500,
            exercises: [{ id: 'ex-99', name: 'Deadlift', status: 'completed', sets: [{ reps: 5, completed: true }] }],
          },
        ],
      })
      sync.setLocalStateOwner(owner)

      let persisted = false
      const result = await sync.hydrateUserState({
        accessToken: 'token-b',
        userId: 2,
        mergeLocal: true,
        fetchRemoteState: async () => ({ user: { id: 2, email: 'b@example.com' }, state: null }),
        persistSnapshot: async () => {
          persisted = true
          return {}
        },
      })

      assert.equal(persisted, false)
      assert.deepEqual(result.favorites, [])
      assert.deepEqual(result.workout.plans, [])
      assert.deepEqual(result.workout.history, [])
      assert.deepEqual(useFavoritesStore.getState().favorites, [])
      assert.deepEqual(useWorkoutStore.getState().plans, [])
      assert.deepEqual(useWorkoutStore.getState().history, [])
      assert.equal(sync.getLocalStateOwner(), '2')
    }
  } finally {
    env.restore()
  }
})

test('hydrateUserState merges genuine guest items into a newly registered account', async () => {
  const env = installMockStorage()
  try {
    const sync = await import('./userStateSync.js')
    const { useFavoritesStore } = await import('../favorites/useFavoritesStore.js')

    sync.resetLocalUserState()
    assert.equal(sync.getLocalStateOwner(), 'guest')

    useFavoritesStore.getState().addFavorite({ id: 'ex-guest', name: 'Air Squat', bodyPart: 'upper legs' })

    let persistedSnapshot = null
    await sync.hydrateUserState({
      accessToken: 'token-new',
      userId: 3,
      mergeLocal: true,
      fetchRemoteState: async () => ({ user: { id: 3, email: 'new@example.com' }, state: null }),
      persistSnapshot: async ({ snapshot }) => {
        persistedSnapshot = snapshot
        return {}
      },
    })

    assert.equal(persistedSnapshot.favorites.length, 1)
    assert.equal(persistedSnapshot.favorites[0].id, 'ex-guest')
    assert.equal(sync.getLocalStateOwner(), '3')
    sync.resetLocalUserState()
  } finally {
    env.restore()
  }
})
