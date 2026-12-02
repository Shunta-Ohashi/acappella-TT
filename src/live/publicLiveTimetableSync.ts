import type {
  LiveTimetableRepository,
  PublicLiveTimetable,
} from './liveTimetableRepository.ts'
import {
  LIVE_HEALTHY_POLLING_INTERVAL_MS,
  LIVE_STATE_MAX_AGE_MS,
  runLiveAuthorizedReadWithDeadline as runLiveReadWithDeadline,
} from './liveTimetableSync.ts'

export interface PublicLiveTimetableState {
  status: 'loading' | 'ready' | 'connection-error' | 'unavailable' | 'invalid-response'
  timetable?: PublicLiveTimetable
  lastFetchedAt?: number
  refreshing: boolean
}

export const initialPublicLiveTimetableState: PublicLiveTimetableState = {
  status: 'loading',
  refreshing: false,
}

export const createPublicLiveTimetableSync = ({
  publicId,
  read,
  onChange,
}: {
  publicId: string
  read: LiveTimetableRepository['loadPublic']
  onChange: (state: PublicLiveTimetableState) => void
}) => {
  let state = initialPublicLiveTimetableState
  let visible = false
  let online = true
  let disposed = false
  let pollingPaused = false
  let failures = 0
  let activeRead: AbortController | undefined
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let expirationTimer: ReturnType<typeof setTimeout> | undefined
  let monotonicExpiration: number | undefined

  const update = (changes: Partial<PublicLiveTimetableState>) => {
    state = { ...state, ...changes }
    onChange(state)
  }

  const cancelPoll = () => {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }

  const cancelRead = () => {
    const read = activeRead
    activeRead = undefined
    read?.abort()
  }

  // Keep this deadline independent of the polling and request timers.
  const expireTimetable = () => {
    clearTimeout(expirationTimer)
    expirationTimer = undefined
    if (!state.timetable || state.lastFetchedAt === undefined ||
      monotonicExpiration === undefined) return
    // The monotonic clock prevents a wall-clock rollback from extending stale
    // content. Keep the wall-clock check for tabs suspended during system sleep.
    const remaining = Math.min(
      monotonicExpiration - performance.now(),
      state.lastFetchedAt + LIVE_STATE_MAX_AGE_MS - Date.now(),
    )
    if (remaining <= 0) {
      update({ timetable: undefined })
    } else {
      expirationTimer = setTimeout(expireTimetable, remaining)
    }
  }

  const refresh = async (manual = false) => {
    if (disposed || !visible || !online || activeRead || (!manual && pollingPaused)) return
    cancelPoll()
    expireTimetable()
    const controller = new AbortController()
    activeRead = controller
    update({ refreshing: true })

    const outcome = await runLiveReadWithDeadline({
      controller,
      read: signal => {
        signal.throwIfAborted()
        return read(publicId, signal)
      },
    })
    if (activeRead !== controller) return
    activeRead = undefined
    expireTimetable()

    const result = outcome.status === 'completed' ? outcome.value : undefined
    if (result?.ok) {
      failures = 0
      pollingPaused = false
      monotonicExpiration = performance.now() + LIVE_STATE_MAX_AGE_MS
      update({
        status: 'ready',
        timetable: result.value,
        lastFetchedAt: Date.now(),
        refreshing: false,
      })
      expireTimetable()
    } else {
      const code = result?.error.code
      if (code === 'NOT_FOUND') {
        failures = 0
        pollingPaused = true
        update({
          status: 'unavailable', timetable: undefined, lastFetchedAt: undefined, refreshing: false,
        })
        expireTimetable()
        return
      }
      failures += 1
      if (code && code !== 'SUPABASE_ERROR') {
        update({
          status: 'invalid-response', timetable: undefined, lastFetchedAt: undefined, refreshing: false,
        })
        expireTimetable()
      } else {
        update({ status: 'connection-error', refreshing: false })
      }
    }

    if (pollingPaused) return
    const delay = failures === 0
      ? LIVE_HEALTHY_POLLING_INTERVAL_MS
      : Math.min(1_000 * 2 ** Math.min(failures, 4), 15_000)
    pollTimer = setTimeout(() => { void refresh() }, delay)
  }

  return {
    refresh,
    setAvailability(nextVisible: boolean, nextOnline: boolean) {
      if (disposed) return
      const wasAvailable = visible && online
      visible = nextVisible
      online = nextOnline
      expireTimetable()
      if (!visible || !online) {
        cancelPoll()
        cancelRead()
        if (!online && (state.status === 'loading' || state.status === 'ready')) {
          update({ status: 'connection-error', refreshing: false })
        } else if (state.refreshing) {
          update({ refreshing: false })
        }
      } else if (!wasAvailable) {
        void refresh()
      }
    },
    dispose() {
      disposed = true
      cancelPoll()
      cancelRead()
      clearTimeout(expirationTimer)
      state = initialPublicLiveTimetableState
    },
  }
}
