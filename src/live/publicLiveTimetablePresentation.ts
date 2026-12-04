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

const subMillisecondPart = (timestamp: string) =>
  Number(`0.${/:\d{2}\.\d{3}(\d+)/.exec(timestamp)?.[1] ?? '0'}`)

export const getPublicLiveProgressNotices = (stage: LiveTimetableStageView) => {
  const notices = stage.entries.flatMap(entry => {
    const subject = entry.kind === 'break' ? '休憩' : `${entry.displayName}の演奏`
    // For the same entry and timestamp, put its ending first in the display.
    const changes = [
      ['end', entry.actualEndedAt, '終了しました'],
      ['start', entry.actualStartedAt, '始まりました'],
    ] as const
    return changes.flatMap(([phase, timestamp, action]) => timestamp === null ? [] : [{
      key: `${entry.position}-${phase}`,
      position: entry.position,
      timestamp,
      milliseconds: Date.parse(timestamp),
      message: `${subject}が${action}`,
    }])
  })
  // PostgreSQL timestamps can retain digits below the precision of Date.parse.
  return notices.sort((left, right) =>
    right.milliseconds - left.milliseconds ||
    subMillisecondPart(right.timestamp) - subMillisecondPart(left.timestamp) ||
    right.position - left.position)
}

export const formatPublicLivePlannedMinute = (minute: number): string => {
  const day = Math.floor(minute / (24 * 60))
  const time = formatMinuteAsLocalTime(minute)
  if (day === 0) return time
  if (day === 1) return `翌日 ${time}`
  return `${day > 0 ? '+' : ''}${day}日 ${time}`
}
