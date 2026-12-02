import { normalizeLiveTimetableUuid } from './liveTimetableId.ts'

const LIVE_TIMETABLE_HASH_PREFIX = '#live='
const PUBLIC_LIVE_VIEW = 'live'

export const createPublicLiveTimetableUrl = (origin: string, publicId: string): string | undefined => {
  const id = normalizeLiveTimetableUuid(publicId)
  if (!id) return undefined
  const url = new URL('/', origin)
  url.searchParams.set('view', PUBLIC_LIVE_VIEW)
  url.hash = id
  return url.href
}

export const resolvePublicLiveTimetableRoute = (
  search: string,
  hash: string,
): { kind: 'public-live'; publicId: string } | { kind: 'invalid' } | undefined => {
  const views = new URLSearchParams(search).getAll('view')
  if (!views.includes(PUBLIC_LIVE_VIEW)) return undefined
  const publicId = views.length === 1 && hash.startsWith('#')
    ? normalizeLiveTimetableUuid(hash.slice(1))
    : undefined
  return publicId ? { kind: 'public-live', publicId } : { kind: 'invalid' }
}

export interface LiveTimetableRoute {
  kind: 'live'
  eventId: string
}

export type RetainedEditorAccountAction = 'sign-out' | 'workspace-switch'
export type RetainedEditorAccountBlockReason =
  | 'cloud-operation'
  | 'editor-state'
  | 'guard-unavailable'
export type RetainedEditorAccountGuardDecision =
  | { allowed: true }
  | { allowed: false; reason: RetainedEditorAccountBlockReason }
export type RetainedEditorAccountGuard = (
  action: RetainedEditorAccountAction,
) => RetainedEditorAccountGuardDecision

export const resolveRetainedEditorAccountGuardDecision = ({
  cloudNavigationLocked,
  editorNavigationAllowed,
}: {
  cloudNavigationLocked: boolean
  editorNavigationAllowed: boolean
}): RetainedEditorAccountGuardDecision => {
  if (cloudNavigationLocked) {
    return { allowed: false, reason: 'cloud-operation' }
  }
  return editorNavigationAllowed
    ? { allowed: true }
    : { allowed: false, reason: 'editor-state' }
}

export interface RetainedEditorAccountGuardRegistry {
  register: (
    scopeKey: string,
    guard: RetainedEditorAccountGuard,
  ) => () => void
  canRun: (input: {
    required: boolean
    scopeKey: string
    action: RetainedEditorAccountAction
  }) => RetainedEditorAccountGuardDecision
}

export const createRetainedEditorAccountGuardRegistry =
(): RetainedEditorAccountGuardRegistry => {
  let registration: {
    scopeKey: string
    guard: RetainedEditorAccountGuard
  } | undefined

  return {
    register: (scopeKey, guard) => {
      const next = { scopeKey, guard }
      registration = next
      return () => {
        if (registration === next) registration = undefined
      }
    },
    canRun: ({ required, scopeKey, action }) => {
      if (!required) return { allowed: true }
      if (!registration || registration.scopeKey !== scopeKey) {
        return { allowed: false, reason: 'guard-unavailable' }
      }
      return registration.guard(action)
    },
  }
}

export const createLiveTimetableHash = (eventId: string): string =>
  `${LIVE_TIMETABLE_HASH_PREFIX}${encodeURIComponent(eventId)}`

export const createLiveTimetableRouteInstanceKey = (
  accountScopeKey: string,
  eventId: string,
): string => JSON.stringify([accountScopeKey, eventId])

export const resolveLiveTimetableHash = (
  hash: string,
): LiveTimetableRoute | undefined => {
  if (!hash.startsWith(LIVE_TIMETABLE_HASH_PREFIX)) return undefined
  const encoded = hash.slice(LIVE_TIMETABLE_HASH_PREFIX.length)
  if (!encoded || encoded.includes('&')) return undefined
  try {
    const eventId = decodeURIComponent(encoded)
    return eventId.trim().length > 0 ? { kind: 'live', eventId } : undefined
  } catch {
    return undefined
  }
}

export const shouldKeepCloudEditorMounted = (
  wasMounted: boolean,
  route: LiveTimetableRoute | undefined,
): boolean => wasMounted || route === undefined

export const createLocalAppReturnUrl = (
  pathname: string,
  search: string,
): string => `${pathname}${search}`

