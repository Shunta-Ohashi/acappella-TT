import { normalizeLiveTimetableUuid } from './liveTimetableId.ts'
import { createPublicLiveTimetableUrl } from './liveTimetableRouting.ts'
import type { PublicLiveTimetable } from './liveTimetableRepository.ts'

export interface LivePushStage {
  projectionVersion: string
  dayPosition: number
  stagePosition: number
}

export const isLivePushProjectionVersion = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,18}$/u.test(value) &&
  BigInt(value) <= 9223372036854775807n

export const isLivePushPosition = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647

export const readLivePushStage = (search: string): LivePushStage | 'invalid' | undefined => {
  const params = new URLSearchParams(search)
  const fields = ['day', 'stage', 'projectionVersion'].map(name => params.getAll(name))
  if (fields.every(values => values.length === 0)) return undefined
  if (fields.some(values => values.length !== 1)) return 'invalid'
  const [[day], [stage], [projectionVersion]] = fields
  if (!/^(0|[1-9]\d{0,9})$/u.test(day) || !/^(0|[1-9]\d{0,9})$/u.test(stage) ||
    !isLivePushPosition(Number(day)) || !isLivePushPosition(Number(stage)) ||
    !isLivePushProjectionVersion(projectionVersion)) return 'invalid'
  return { dayPosition: Number(day), stagePosition: Number(stage), projectionVersion }
}

export const resolveLivePushStage = (
  timetable: PublicLiveTimetable,
  target: LivePushStage | 'invalid',
): LivePushStage | undefined => target !== 'invalid' &&
  timetable.projectionVersion === target.projectionVersion &&
  timetable.eventDays.some(day => day.position === target.dayPosition) &&
  timetable.stages.some(stage => stage.eventDayPosition === target.dayPosition &&
    stage.position === target.stagePosition) ? target : undefined

export const createLivePushClickUrl = (origin: string, publicId: string, target: LivePushStage) => {
  const url = new URL(createPublicLiveTimetableUrl(origin, publicId)!)
  url.searchParams.set('day', String(target.dayPosition))
  url.searchParams.set('stage', String(target.stagePosition))
  url.searchParams.set('projectionVersion', target.projectionVersion)
  return url.href
}

export const readLiveHomeLink = (origin: string, input: string): string | undefined => {
  try {
    const url = new URL(input.trim(), origin)
    const publicId = normalizeLiveTimetableUuid(url.hash.slice(1))
    if (url.origin === origin && url.pathname === '/' && !url.username && !url.password &&
      url.searchParams.getAll('view').join() === 'live' && publicId) {
      return createPublicLiveTimetableUrl(origin, publicId)
    }
  } catch {
    return undefined
  }
}

export const isLivePushHome = (search: string) =>
  new URLSearchParams(search).getAll('view').join() === 'live-home'
