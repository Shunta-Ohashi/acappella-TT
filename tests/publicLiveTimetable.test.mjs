import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveAppStartupMode } from '../src/appStartup.ts'
import { resolveCloudConfig } from '../src/cloud/cloudConfig.ts'
import {
  resolveLiveTimetableHash,
  resolvePublicLiveTimetableRoute,
} from '../src/live/liveTimetableRouting.ts'
import { formatLiveTimetableTimestamp } from '../src/live/liveTimetablePresentation.ts'
import { parsePublicLiveTimetable } from '../src/live/liveTimetableRepository.ts'
import { createPublicLiveTimetableReader } from '../src/live/publicLiveTimetableClient.ts'
import {
  formatPublicLivePlannedMinute,
  getPublicLiveProgressNotices,
  getPublicLiveTimetableSummary,
  resolvePublicLiveTimetableSelection,
} from '../src/live/publicLiveTimetablePresentation.ts'
import { createPublicLiveTimetableSync } from '../src/live/publicLiveTimetableSync.ts'
import { createPublicLiveFixture, publicLiveFixtureId } from './fixtures/publicLiveTimetable.mjs'

test('公開routeは専用queryとUUIDを検証し、Cloud認証より先に分岐する', () => {
  const id = 'abadcafe-0000-4000-8000-000000000001'
  assert.deepEqual(resolvePublicLiveTimetableRoute('?view=live', `#${id.toUpperCase()}`),
    { kind: 'public-live', publicId: id })
  for (const hash of ['', '#', '#invalid', `#${id}&extra=1`, '#share=value', '#live=event']) {
    assert.deepEqual(resolvePublicLiveTimetableRoute('?view=live', hash), { kind: 'invalid' })
  }
  assert.deepEqual(resolvePublicLiveTimetableRoute('?view=live&view=live', `#${id}`),
    { kind: 'invalid' })
  assert.equal(resolvePublicLiveTimetableRoute('', `#${id}`), undefined)
  assert.equal(resolvePublicLiveTimetableRoute('?other=live', '#share=value'), undefined)
  assert.deepEqual(resolveLiveTimetableHash('#live=event'), { kind: 'live', eventId: 'event' })
  for (const cloudStatus of ['disabled', 'invalid', 'enabled']) {
    assert.equal(resolveAppStartupMode({ isPublicLive: true, isShare: false, cloudStatus }), 'public-live')
  }
})

test('公開readerはPublishable Keyで既存のRPCを呼び、ID・応答・中断を検証する', async t => {
  const config = resolveCloudConfig({
    supabaseUrl: 'http://127.0.0.1:5180',
    supabasePublishableKey: 'sb_publishable_local_public_live_fixture',
  })
  assert.equal(config.status, 'enabled')
  let response = () => Response.json(createPublicLiveFixture())
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, _options) => response())
  const read = createPublicLiveTimetableReader(config)
  assert.equal((await read('invalid')).error.code, 'INVALID_ARGUMENT')
  assert.equal(fetch.mock.callCount(), 0)

  const controller = new AbortController()
  const result = await read(publicLiveFixtureId, controller.signal)
  assert.equal(result.ok, true)
  assert.equal(result.value.publicId, publicLiveFixtureId)
  const [url, options] = fetch.mock.calls[0].arguments
  const request = new Request(url, options)
  assert.equal(request.url, `${config.supabaseUrl}/rest/v1/rpc/load_live_timetable_public`)
  assert.equal(request.method, 'POST')
  assert.equal(request.headers.get('apikey'), config.supabasePublishableKey)
  const authorization = request.headers.get('Authorization')
  assert.ok(authorization === null || authorization === `Bearer ${config.supabasePublishableKey}`)
  assert.deepEqual(await request.json(), { p_public_id: publicLiveFixtureId })
  controller.abort()
  assert.equal(options.signal.aborted, true)

  response = () => Response.json(null)
  assert.equal((await read(publicLiveFixtureId)).error.code, 'NOT_FOUND')
  response = () => Response.json({ ...createPublicLiveFixture(), workspaceId: 'unlisted' })
  assert.equal((await read(publicLiveFixtureId)).error.code, 'INVALID_RESPONSE')
  response = () => Response.json(createPublicLiveFixture('10000000-0000-4000-8000-000000000011'))
  assert.equal((await read(publicLiveFixtureId)).error.code, 'INVALID_RESPONSE')
  response = () => new Response('invalid json')
  assert.equal((await read(publicLiveFixtureId)).error.code, 'INVALID_RESPONSE')
  response = () => { throw new TypeError('network unavailable') }
  assert.equal((await read(publicLiveFixtureId)).error.code, 'SUPABASE_ERROR')
})

test('開催日・Stage選択はイベント時間帯で初期化し、位置が存在する限り維持する', () => {
  const timetable = parsePublicLiveTimetable(createPublicLiveFixture())
  assert.ok(timetable)
  const now = Date.parse('2026-11-27T15:00:00Z')
  const today = resolvePublicLiveTimetableSelection(timetable, {}, now)
  assert.equal(today.day.date, '2026-11-28')
  assert.equal(today.stage.position, 2)
  const selection = { dayPosition: 0, stagePosition: 1 }
  assert.equal(resolvePublicLiveTimetableSelection(timetable, selection, now).stage.position, 1)
  const changed = { ...timetable, stages: timetable.stages.filter(stage => stage.position !== 1) }
  assert.equal(resolvePublicLiveTimetableSelection(changed, selection, now).stage.position, 0)
  assert.equal(resolvePublicLiveTimetableSelection({ ...changed, stages: [] }, selection, now).stage,
    undefined)
  assert.equal(resolvePublicLiveTimetableSelection(timetable, {}, 0).day.position, 0)
})

test('選択したStageから現在・次の枠・その次の枠を求め、日またぎを表示する', () => {
  const timetable = parsePublicLiveTimetable(createPublicLiveFixture())
  const summaryAt = (dayPosition, stagePosition) => getPublicLiveTimetableSummary(
    resolvePublicLiveTimetableSelection(timetable, { dayPosition, stagePosition }, 0).stage,
  )
  const summary = summaryAt(0, 0)
  assert.equal(summary.current.displayName, '月明かりカルテット')
  assert.equal(summary.next.kind, 'break')
  assert.equal(summary.following.displayName, 'コーラス・ラボ')
  assert.equal(summary.nextPerformance, undefined)
  assert.equal(summaryAt(0, 1).next, undefined)
  assert.equal(summaryAt(0, 1).following, undefined)
  assert.equal(summaryAt(0, 5).next.displayName, 'スカイライン')
  assert.match(summaryAt(0, 5).following.displayName, /^星をつなぐ歌声/)
  assert.equal(summaryAt(0, 6).current.kind, 'break')
  assert.equal(summaryAt(0, 6).following, undefined)
  assert.equal(summaryAt(1, 2).current, undefined)
  assert.equal(summaryAt(1, 2).next.displayName, '青空アンサンブル')
  assert.equal(summaryAt(1, 2).following, undefined)
  assert.equal(summaryAt(1, 3).next.displayName, '四季の歌')
  assert.equal(summaryAt(1, 3).following.displayName, 'ポラリス')
  assert.equal(summaryAt(1, 4).next, undefined)
  assert.equal(summaryAt(1, 4).following, undefined)
  assert.equal(formatPublicLivePlannedMinute(1439), '23:59')
  assert.equal(formatPublicLivePlannedMinute(1445), '翌日 00:05')
  assert.equal(formatPublicLivePlannedMinute(2880), '+2日 00:00')
})

test('格納順に依存せず未開始の枠を選び、同じ名称の別枠を残す', () => {
  const fixture = createPublicLiveFixture()
  const main = fixture.stages[0]
  const [done, active, rest, performance] = main.entries
  main.entries = [
    { ...performance, position: 4 },
    { ...rest, position: 3 },
    { ...active, position: 0 },
    { ...rest, position: 1 },
    { ...done, position: 2 },
  ]
  main.currentEntryPosition = 0
  main.nextEntryPosition = 1
  main.nextPerformancePosition = 4
  main.sections.push({ name: '翌日公演', position: 1, plannedStartTime: '00:05', plannedEndTime: null })
  const timetable = parsePublicLiveTimetable(fixture)
  assert.ok(timetable)
  const stage = timetable.stages[0]
  const summary = getPublicLiveTimetableSummary(stage)
  assert.equal(summary.next.position, 1)
  assert.equal(summary.following.position, 3)
  assert.equal(summary.following.displayName, summary.next.displayName)
  assert.equal(summary.nextPerformance.position, 4)
  assert.deepEqual(summary.entries.map(entry => entry.position), [0, 1, 2, 3, 4])
  assert.deepEqual(stage.entries.map(entry => entry.position), [4, 3, 0, 1, 2])
})

test('選択中の開催日・Stageの実時刻からお知らせを毎回組み立てる', () => {
  const fixture = createPublicLiveFixture()
  const readNotices = (dayPosition, stagePosition) => {
    const timetable = parsePublicLiveTimetable(fixture)
    assert.ok(timetable)
    const { stage } = resolvePublicLiveTimetableSelection(timetable, { dayPosition, stagePosition }, 0)
    return getPublicLiveProgressNotices(stage)
  }

  const initial = readNotices(0, 0)
  assert.deepEqual(initial.map(notice => [notice.timestamp, notice.message]), [
    ['2026-11-27T14:50:00Z', '月明かりカルテットの演奏が始まりました'],
    ['2026-11-27T14:48:00Z', 'ハーモニー・ノートの演奏が終了しました'],
    ['2026-11-27T14:33:00Z', 'ハーモニー・ノートの演奏が始まりました'],
  ])
  assert.deepEqual(readNotices(0, 0), initial)
  assert.deepEqual(readNotices(0, 1), [])
  assert.deepEqual(readNotices(1, 3), [])
  assert.deepEqual(readNotices(1, 2).map(notice => notice.message), [
    'オープニングの演奏が終了しました', 'オープニングの演奏が始まりました',
  ])

  const main = fixture.stages[0]
  Object.assign(main, {
    progressStatus: 'waiting', currentEntryPosition: null, nextEntryPosition: 3,
  })
  Object.assign(main.entries[1], { status: 'completed', actualEndedAt: '2026-11-27T15:00:00Z' })
  Object.assign(main.entries[2], {
    status: 'completed', actualStartedAt: '2026-11-28T00:00:00+09:00', actualEndedAt: '2026-11-27T15:00:00Z',
  })
  const updated = readNotices(0, 0)
  assert.deepEqual(updated.map(notice => notice.message), [
    '休憩が終了しました', '休憩が始まりました', '月明かりカルテットの演奏が終了しました',
    ...initial.map(notice => notice.message),
  ])
  assert.equal(new Set(updated.map(notice => notice.key)).size, updated.length)
  assert.equal(formatLiveTimetableTimestamp(updated[1].timestamp, fixture.live.timeZone), '11/28 00:00:00')
  main.entries.reverse()
  assert.deepEqual(readNotices(0, 0), updated)
})

test('実時刻のミリ秒未満が異なるお知らせは新しい方を先にする', () => {
  const timetable = parsePublicLiveTimetable(createPublicLiveFixture())
  assert.ok(timetable)
  const [stage] = timetable.stages
  const [first, second] = stage.entries
  const entries = [
    { ...first, actualStartedAt: '2026-11-27T14:33:00.123456+00:00', actualEndedAt: null },
    { ...second, actualStartedAt: '2026-11-27T23:33:00.1234+09:00', actualEndedAt: null },
  ]
  assert.deepEqual(getPublicLiveProgressNotices({ ...stage, entries }).map(notice => notice.key), [
    `${first.position}-start`, `${second.position}-start`,
  ])
})

const response = (code) => ({ ok: false, error: { code, message: code } })
const success = { ok: true, value: parsePublicLiveTimetable(createPublicLiveFixture()) }
const flush = () => new Promise(resolve => setImmediate(resolve))

const setupSync = t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date('2026-11-27T09:00:00Z') })
  const reads = []
  const states = []
  const sync = createPublicLiveTimetableSync({
    publicId: publicLiveFixtureId,
    read: (id, signal) => new Promise(resolve => reads.push({ id, signal, resolve })),
    onChange: state => states.push(state),
  })
  t.after(() => sync.dispose())
  return {
    sync,
    reads,
    get state() { return states.at(-1) },
    async tick(milliseconds) {
      t.mock.timers.tick(milliseconds)
      await flush()
    },
    async settle(result, index = reads.length - 1) {
      reads[index].resolve(result)
      await flush()
    },
  }
}

test('初回・手動・30秒pollが重複せず、非表示中の通信は止まる', async t => {
  const run = setupSync(t)
  run.sync.setAvailability(false, true)
  assert.equal(run.reads.length, 0)
  run.sync.setAvailability(true, true)
  await run.sync.refresh(true)
  assert.deepEqual(run.reads.map(read => read.id), [publicLiveFixtureId])
  await run.settle(success)
  await run.tick(29_999)
  assert.equal(run.reads.length, 1)
  await run.tick(1)
  assert.equal(run.reads.length, 2)
  run.sync.setAvailability(false, true)
  assert.equal(run.reads[1].signal.aborted, true)
  await run.tick(50_000)
  assert.equal(run.reads.length, 2)
  run.sync.setAvailability(true, true)
  await flush()
  assert.equal(run.reads.length, 3)
})

test('取得失敗で前回の内容を残し、次のread待機中でも45秒で消す', async t => {
  const run = setupSync(t)
  run.sync.setAvailability(true, true)
  await flush()
  await run.settle(success)
  const received = run.state.lastFetchedAt
  await run.tick(30_000)
  await run.tick(7_000)
  await run.settle(response('SUPABASE_ERROR'))
  assert.equal(run.state.status, 'connection-error')
  assert.equal(run.state.timetable, success.value)
  await run.tick(2_000)
  await run.tick(5_999)
  assert.equal(run.state.refreshing, true)
  assert.equal(run.state.timetable, success.value)
  await run.tick(1)
  assert.equal(run.state.refreshing, true)
  assert.equal(run.state.lastFetchedAt, received)
  assert.equal(run.state.timetable, undefined)
  await run.settle(success)
  assert.equal(run.state.timetable, success.value)
})

test('停止応答はデータを消し、タブ・回線復帰や手動取得失敗でpollを再開しない', async t => {
  const run = setupSync(t)
  run.sync.setAvailability(true, true)
  await flush()
  await run.settle(success)
  void run.sync.refresh(true)
  await flush()
  await run.settle(response('NOT_FOUND'))
  assert.equal(run.state.status, 'unavailable')
  assert.equal(run.state.timetable, undefined)
  run.sync.setAvailability(false, false)
  run.sync.setAvailability(true, true)
  await run.tick(60_000)
  assert.equal(run.reads.length, 2)

  void run.sync.refresh(true)
  await flush()
  await run.settle(response('SUPABASE_ERROR'))
  await run.tick(60_000)
  assert.equal(run.reads.length, 3)
  void run.sync.refresh(true)
  await flush()
  await run.settle(success)
  await run.tick(30_000)
  assert.equal(run.reads.length, 5)
})

test('非表示でタイマーが実行されなくても復帰時に期限を再判定し、回線復帰で取得する', async t => {
  const run = setupSync(t)
  run.sync.setAvailability(true, true)
  await flush()
  await run.settle(success)
  run.sync.setAvailability(false, true)
  t.mock.timers.setTime(Date.now() + 45_001)
  run.sync.setAvailability(true, true)
  assert.equal(run.state.timetable, undefined)
  await flush()
  assert.equal(run.reads.length, 2)
  run.sync.setAvailability(true, false)
  assert.equal(run.reads[1].signal.aborted, true)
  assert.equal(run.state.status, 'connection-error')
  run.sync.setAvailability(true, true)
  await flush()
  assert.equal(run.reads.length, 3)
})

test('端末時刻が戻っても最後の取得から45秒で公開内容を消す', async t => {
  let monotonicTime = 100
  t.mock.method(performance, 'now', () => monotonicTime)
  const run = setupSync(t)
  run.sync.setAvailability(true, true)
  await flush()
  await run.settle(success)
  const received = run.state.lastFetchedAt
  run.sync.setAvailability(false, false)
  t.mock.timers.setTime(received - 60_000)

  monotonicTime += 44_999
  run.sync.setAvailability(true, false)
  assert.equal(run.state.timetable, success.value)

  monotonicTime += 1
  run.sync.setAvailability(true, false)
  assert.equal(run.state.timetable, undefined)
  assert.equal(run.state.lastFetchedAt, received)
})

test('不正な応答は即時に破棄し、10秒で中断した応答や終了後の応答を無視する', async t => {
  const run = setupSync(t)
  run.sync.setAvailability(true, true)
  await flush()
  await run.settle(success)
  void run.sync.refresh(true)
  await flush()
  await run.settle(response('INVALID_RESPONSE'))
  assert.equal(run.state.timetable, undefined)
  assert.equal(run.state.status, 'invalid-response')
  await run.tick(2_000)
  await run.tick(10_000)
  assert.equal(run.reads[2].signal.aborted, true)
  assert.equal(run.state.status, 'connection-error')
  await run.tick(4_000)
  await run.settle(response('NOT_FOUND'))
  assert.equal(run.state.status, 'unavailable')
  await run.settle(success, 2)
  assert.equal(run.state.status, 'unavailable')
  assert.equal(run.state.timetable, undefined)
  void run.sync.refresh(true)
  await flush()
  run.sync.dispose()
  assert.equal(run.reads[4].signal.aborted, true)
  await run.settle(success)
  assert.equal(run.state.timetable, undefined)
})
