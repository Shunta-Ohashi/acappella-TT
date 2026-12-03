import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CloudConfig } from '../cloud/cloudConfig.ts'
import type { EnabledCloudConfig } from '../cloud/supabaseClient.ts'
import type {
  LiveTimetableEntryView,
  LiveTimetableStageView,
} from '../live/liveTimetableRepository.ts'
import { formatLiveTimetableTimestamp } from '../live/liveTimetablePresentation.ts'
import { resolvePublicLiveTimetableRoute } from '../live/liveTimetableRouting.ts'
import { createPublicLiveTimetableReader } from '../live/publicLiveTimetableClient.ts'
import {
  formatPublicLivePlannedMinute,
  getPublicLiveProgressNotices,
  getPublicLiveTimetableSummary,
  resolvePublicLiveTimetableSelection,
  type PublicLiveTimetableSelection,
} from '../live/publicLiveTimetablePresentation.ts'
import {
  createPublicLiveTimetableSync,
  initialPublicLiveTimetableState,
  type PublicLiveTimetableState,
} from '../live/publicLiveTimetableSync.ts'
import './PublicLiveTimetablePage.css'

const subscribeToHash = (notify: () => void) => {
  window.addEventListener('hashchange', notify)
  return () => window.removeEventListener('hashchange', notify)
}

const getHash = () => window.location.hash

export function PublicLiveTimetablePage({ config }: { config: CloudConfig }) {
  const hash = useSyncExternalStore(subscribeToHash, getHash)
  const route = resolvePublicLiveTimetableRoute(window.location.search, hash)
  if (route?.kind === 'public-live' && config.status === 'enabled') {
    return <PublicLiveTimetableView key={route.publicId} publicId={route.publicId} config={config} />
  }
  return (
    <main className="public-live">
      <header className="public-live-panel">
        <h1>Live TT</h1>
        <p role="alert">
          {route?.kind !== 'public-live'
            ? 'この閲覧リンクを開けません。共有されたURLを確認してください。'
            : 'クラウド設定を確認できないため、Live TTを取得できません。'}
        </p>
      </header>
    </main>
  )
}

const stageStatusLabels: Record<LiveTimetableStageView['progressStatus'], string> = {
  empty: '枠なし',
  not_started: '開始前',
  waiting: '次の開始待ち',
  in_progress: '進行中',
  completed: '終了',
}

const entryStatusLabels: Record<LiveTimetableEntryView['status'], string> = {
  pending: '開始前',
  in_progress: '進行中',
  completed: '終了',
}

const entryName = (entry: LiveTimetableEntryView) =>
  entry.kind === 'break' ? '休憩' : entry.displayName

const currentEntryLabel = (entry: LiveTimetableEntryView) =>
  entry.kind === 'break' ? '休憩中' : '演奏中'

function PlannedRange({ entry }: { entry: LiveTimetableEntryView }) {
  return (
    <>
      <span className="public-live-time-point">{formatPublicLivePlannedMinute(entry.plannedStartMinute)}</span>
      <span className="public-live-time-point">〜{formatPublicLivePlannedMinute(entry.plannedEndMinute)}</span>
    </>
  )
}

function EntryTimes({ entry, timeZone, showPlanned = true }: {
  entry: LiveTimetableEntryView
  timeZone: string
  showPlanned?: boolean
}) {
  if (!showPlanned && !entry.actualStartedAt && !entry.actualEndedAt) return null
  return (
    <dl className="public-live-times">
      {showPlanned && <div><dt>予定</dt><dd><PlannedRange entry={entry} /></dd></div>}
      {entry.actualStartedAt && (
        <div>
          <dt>実開始</dt>
          <dd>{formatLiveTimetableTimestamp(entry.actualStartedAt, timeZone)}</dd>
        </div>
      )}
      {entry.actualEndedAt && (
        <div>
          <dt>実終了</dt>
          <dd>{formatLiveTimetableTimestamp(entry.actualEndedAt, timeZone)}</dd>
        </div>
      )}
    </dl>
  )
}

function UpcomingEntry({ title, entry }: {
  title: string
  entry: LiveTimetableEntryView
}) {
  return (
    <div>
      <dt>{title}</dt>
      <dd>
        <strong>{entryName(entry)}</strong>
        <span className="public-live-upcoming-time">
          予定 <strong>{formatPublicLivePlannedMinute(entry.plannedStartMinute)}</strong>
          <span>〜{formatPublicLivePlannedMinute(entry.plannedEndMinute)}</span>
        </span>
      </dd>
    </div>
  )
}

const RECENT_PROGRESS_NOTICE_COUNT = 5

function StageProgressNotices({ stage, timeZone }: { stage: LiveTimetableStageView; timeZone: string }) {
  const [showAll, setShowAll] = useState(false)
  const notices = getPublicLiveProgressNotices(stage)
  const remaining = notices.length - RECENT_PROGRESS_NOTICE_COUNT
  const visibleNotices = showAll ? notices : notices.slice(0, RECENT_PROGRESS_NOTICE_COUNT)

  return (
    <details className="public-live-panel public-live-notices" onToggle={event => {
      if (!event.currentTarget.open) setShowAll(false)
    }}>
      <summary>進行のお知らせ</summary>
      <div className="public-live-notices-content">
        {remaining > 0 && (
          <button type="button" aria-expanded={showAll} aria-controls="public-live-notice-list"
            onClick={() => setShowAll(!showAll)}>
            {showAll ? '最新5件に戻す' : `残り${remaining}件を表示`}
          </button>
        )}
        {notices.length === 0 ? <p>まだ進行の記録はありません</p> : (
          <ol id="public-live-notice-list" role="list">
            {visibleNotices.map(notice => (
              <li key={notice.key}>
                <time dateTime={new Date(notice.milliseconds).toISOString()}>
                  {formatLiveTimetableTimestamp(notice.timestamp, timeZone)}
                </time>
                <span>{notice.message}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  )
}

function StageProgress({ stage, timeZone }: { stage: LiveTimetableStageView; timeZone: string }) {
  const { entries, current, next, following, nextPerformance } = getPublicLiveTimetableSummary(stage)
  return (
    <>
      <section className="public-live-progress" aria-labelledby="public-live-progress">
        <div className="public-live-row">
          <h2 id="public-live-progress">進行状況</h2>
          {!current && (
            <span className="public-live-status">{stageStatusLabels[stage.progressStatus]}</span>
          )}
        </div>
        {current ? (
          <div className="public-live-current" data-kind={current.kind}>
            {current.kind === 'performance' && (
              <p className="public-live-current-label">{currentEntryLabel(current)}</p>
            )}
            <h3 className="public-live-current-name">
              {current.kind === 'performance' ? current.displayName : currentEntryLabel(current)}
            </h3>
            <EntryTimes entry={current} timeZone={timeZone} />
          </div>
        ) : <p className="public-live-no-current">進行中の枠はありません</p>}
        {next ? (
          <dl className="public-live-panel public-live-upcoming">
            <UpcomingEntry title="次の枠" entry={next} />
            {following && <UpcomingEntry title="その次の枠" entry={following} />}
            {nextPerformance && <UpcomingEntry title="次の出演" entry={nextPerformance} />}
          </dl>
        ) : <p className="public-live-no-current">次の枠はありません</p>}
      </section>
      <StageProgressNotices
        key={`${stage.eventDayPosition}-${stage.position}-${stage.projectionVersion}`}
        stage={stage}
        timeZone={timeZone}
      />
      <section className="public-live-panel" aria-labelledby="public-live-list">
        <h2 id="public-live-list">進行一覧</h2>
        {entries.length === 0 ? <p>このStageに進行枠はありません。</p> : (
          <ol className="public-live-entries" role="list">
            {entries.map(entry => {
              const isCurrent = current?.position === entry.position
              return (
                <li
                  key={entry.position}
                  aria-current={isCurrent ? 'step' : undefined}
                  data-kind={entry.kind}
                  data-progress={entry.status}
                >
                  <div className="public-live-entry-heading">
                    <strong>{entryName(entry)}</strong>
                    <span className="public-live-status">
                      {isCurrent ? currentEntryLabel(entry) : entryStatusLabels[entry.status]}
                    </span>
                  </div>
                  <div className="public-live-entry-plan">予定 <PlannedRange entry={entry} /></div>
                  <EntryTimes entry={entry} timeZone={timeZone} showPlanned={false} />
                </li>
              )
            })}
          </ol>
        )}
      </section>
    </>
  )
}

const describeSyncStatus = (state: PublicLiveTimetableState): string => {
  switch (state.status) {
    case 'loading':
      return '読み込み中…'
    case 'unavailable':
      return '公開中のLive TTが見つかりません。'
    case 'invalid-response':
      return 'Live TTの応答を確認できません。'
    case 'connection-error':
      if (state.timetable) return '更新できません。前回取得時点の情報を表示しています。'
      if (state.lastFetchedAt !== undefined) return '表示の有効期限が切れました。通信状態を確認してください。'
      return 'Live TTを取得できません。通信状態を確認してください。'
    case 'ready':
      return state.timetable ? '' : '表示の有効期限が切れました。最新情報の取得をお待ちください。'
  }
}

function PublicLiveTimetableView({ publicId, config }: {
  publicId: string
  config: EnabledCloudConfig
}) {
  const [view, setView] = useState<{
    state: PublicLiveTimetableState
    selection: PublicLiveTimetableSelection
  }>({ state: initialPublicLiveTimetableState, selection: {} })
  const syncRef = useRef<ReturnType<typeof createPublicLiveTimetableSync> | null>(null)

  useEffect(() => {
    const sync = createPublicLiveTimetableSync({
      publicId,
      read: createPublicLiveTimetableReader(config),
      onChange: state => {
        const route = resolvePublicLiveTimetableRoute(window.location.search, getHash())
        if (route?.kind !== 'public-live' || route.publicId !== publicId) return
        setView(previous => {
          const { timetable, lastFetchedAt } = state
          if (!timetable || timetable === previous.state.timetable || lastFetchedAt === undefined) {
            return { ...previous, state }
          }
          const { day, stage } = resolvePublicLiveTimetableSelection(
            timetable, previous.selection, lastFetchedAt,
          )
          return { state, selection: { dayPosition: day?.position, stagePosition: stage?.position } }
        })
      },
    })
    syncRef.current = sync
    const updateAvailability = () => {
      sync.setAvailability(document.visibilityState === 'visible', navigator.onLine)
    }
    const pause = () => sync.setAvailability(false, navigator.onLine)
    document.addEventListener('visibilitychange', updateAvailability)
    window.addEventListener('online', updateAvailability)
    window.addEventListener('offline', updateAvailability)
    window.addEventListener('pageshow', updateAvailability)
    window.addEventListener('pagehide', pause)
    updateAvailability()
    return () => {
      sync.dispose()
      syncRef.current = null
      document.removeEventListener('visibilitychange', updateAvailability)
      window.removeEventListener('online', updateAvailability)
      window.removeEventListener('offline', updateAvailability)
      window.removeEventListener('pageshow', updateAvailability)
      window.removeEventListener('pagehide', pause)
    }
  }, [config, publicId])

  const { state, selection } = view
  const { timetable, lastFetchedAt } = state
  const date = lastFetchedAt === undefined ? undefined : new Date(lastFetchedAt)
  const selected = timetable && lastFetchedAt !== undefined
    ? resolvePublicLiveTimetableSelection(timetable, selection, lastFetchedAt)
    : undefined
  const statusMessage = describeSyncStatus(state)

  return (
    <main className="public-live" aria-labelledby="public-live-title">
      <header className="public-live-header">
        <div className="public-live-header-heading">
          <h1 id="public-live-title">{timetable?.eventName ?? 'Live TT'}</h1>
          <button type="button" disabled={state.refreshing} onClick={() => void syncRef.current?.refresh(true)}>
            {state.refreshing ? '取得中…' : '更新'}
          </button>
        </div>
        <div className="public-live-row public-live-sync">
          <span>最終取得 {date ? (
            <time dateTime={date.toISOString()}>
              {date.toLocaleTimeString('ja-JP', { hourCycle: 'h23' })}
            </time>
          ) : '—'}</span>
          {timetable && <span>表示時刻 {timetable.timeZone}</span>}
        </div>
        {selected?.day && (
          <section className="public-live-filters" aria-label="表示対象">
            <label>
              開催日
              <select
                value={selected.day.position}
                onChange={event => {
                  const dayPosition = Number(event.currentTarget.value)
                  setView(previous => ({ ...previous, selection: { dayPosition } }))
                }}
              >
                {selected.days.map(day => <option key={day.position} value={day.position}>{day.date}</option>)}
              </select>
            </label>
            <label>
              Stage
              <select
                disabled={!selected.stage}
                value={selected.stage?.position ?? ''}
                onChange={event => {
                  const stagePosition = Number(event.currentTarget.value)
                  setView(previous => ({
                    ...previous,
                    selection: { dayPosition: selected.day?.position, stagePosition },
                  }))
                }}
              >
                {!selected.stage && <option value="">Stageなし</option>}
                {selected.stages.map(stage => <option key={stage.position} value={stage.position}>{stage.name}</option>)}
              </select>
            </label>
          </section>
        )}
        <div role="status">
          {statusMessage && <p className="public-live-message" data-status={state.status}>{statusMessage}</p>}
        </div>
      </header>
      {timetable && selected && (
        <>
          {!selected.day && <p className="public-live-panel">開催日がありません。</p>}
          {selected.stage
            ? <StageProgress stage={selected.stage} timeZone={timetable.timeZone} />
            : selected.day && <p className="public-live-panel">この開催日にStageはありません。</p>}
        </>
      )}
    </main>
  )
}
