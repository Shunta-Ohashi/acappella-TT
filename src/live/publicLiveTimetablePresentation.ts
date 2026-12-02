import { formatMinuteAsLocalTime } from '../domain/timeline.ts'
import type {
  LiveTimetableStageView,
  PublicLiveTimetable,
} from './liveTimetableRepository.ts'

export interface PublicLiveTimetableSelection {
  dayPosition?: number
  stagePosition?: number
}

const formatEventLocalDate = (timestamp: number, timeZone: string) => {
  try {
    const parts = new Intl.DateTimeFormat('ja-JP', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(timestamp)
    const [year, month, day] = ['year', 'month', 'day'].map(type =>
      parts.find(part => part.type === type)?.value)
    return `${year}-${month}-${day}`
  } catch {
    return undefined
  }
}

export const resolvePublicLiveTimetableSelection = (
  timetable: PublicLiveTimetable,
  selection: PublicLiveTimetableSelection,
  timestamp: number,
) => {
  const days = timetable.eventDays.toSorted((left, right) => left.position - right.position)
  const day = days.find(candidate => candidate.position === selection.dayPosition) ??
    days.find(candidate => candidate.date === formatEventLocalDate(timestamp, timetable.timeZone)) ??
    days[0]
  const stages = timetable.stages
    .filter(candidate => candidate.eventDayPosition === day?.position)
    .toSorted((left, right) => left.position - right.position)
  const stage = stages.find(candidate => candidate.position === selection.stagePosition) ??
    stages[0]
  return { days, day, stages, stage }
}

export const getPublicLiveTimetableSummary = (stage: LiveTimetableStageView) => {
  const entries = stage.entries.toSorted((left, right) => left.position - right.position)
  const current = entries.find(entry => entry.position === stage.currentEntryPosition)
  const next = entries.find(entry => entry.position === stage.nextEntryPosition)
  const following = next && entries.find(entry =>
    entry.position > next.position && entry.status === 'pending')
  const nextPerformance = next?.kind === 'break'
    ? entries.find(entry =>
      entry.position === stage.nextPerformancePosition && entry.position !== following?.position)
    : undefined
  return { entries, current, next, following, nextPerformance }
}

export const formatPublicLivePlannedMinute = (minute: number): string => {
  const day = Math.floor(minute / (24 * 60))
  const time = formatMinuteAsLocalTime(minute)
  if (day === 0) return time
  if (day === 1) return `翌日 ${time}`
  return `${day > 0 ? '+' : ''}${day}日 ${time}`
}
