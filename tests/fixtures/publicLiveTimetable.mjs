export const publicLiveFixtureId = '10000000-0000-4000-8000-000000000002'

const entry = (position, displayName, plannedStartMinute, plannedEndMinute, progress = {}) => ({
  position,
  kind: 'performance',
  displayName,
  plannedStartMinute,
  plannedEndMinute,
  status: 'pending',
  actualStartedAt: null,
  actualEndedAt: null,
  ...progress,
})

const stage = (position, eventDayPosition, name, progress = {}) => ({
  position,
  eventDayPosition,
  name,
  plannedStartTime: '12:00',
  plannedEndTime: null,
  sections: [],
  revision: '1',
  projectionVersion: '1',
  progressStatus: 'empty',
  currentEntryPosition: null,
  nextEntryPosition: null,
  nextPerformancePosition: null,
  updatedAt: '2026-11-27T14:55:00Z',
  entries: [],
  ...progress,
})

const completed = {
  status: 'completed',
  actualStartedAt: '2026-11-27T14:33:00Z',
  actualEndedAt: '2026-11-27T14:48:00Z',
}

export const createPublicLiveFixture = (publicId = publicLiveFixtureId) => ({
  status: 'ok',
  live: {
    publicId,
    eventName: 'アカペラ Live 閲覧デモ',
    timeZone: 'Asia/Tokyo',
    projectionVersion: '1',
    managementRevision: '2',
    eventDays: [
      { date: '2026-11-27', position: 0 },
      { date: '2026-11-28', position: 1 },
    ],
  },
  stages: [
    stage(0, 0, 'メインステージ', {
      plannedStartTime: '23:30',
      sections: [{ name: '夜公演', position: 0, plannedStartTime: '23:30', plannedEndTime: null }],
      progressStatus: 'in_progress',
      currentEntryPosition: 1,
      nextEntryPosition: 2,
      nextPerformancePosition: 3,
      entries: [
        entry(0, 'ハーモニー・ノート', 1410, 1425, completed),
        entry(1, '月明かりカルテット', 1425, 1445, {
          status: 'in_progress', actualStartedAt: '2026-11-27T14:50:00Z',
        }),
        entry(2, '休憩', 1445, 1460, { kind: 'break' }),
        entry(3, 'コーラス・ラボ', 1460, 1480),
      ],
    }),
    stage(1, 0, 'サブステージ'),
    stage(2, 1, 'メインステージ', {
      progressStatus: 'waiting',
      nextEntryPosition: 1,
      nextPerformancePosition: 1,
      entries: [
        entry(0, 'オープニング', 720, 740, {
          status: 'completed',
          actualStartedAt: '2026-11-28T03:00:00Z',
          actualEndedAt: '2026-11-28T03:19:00Z',
        }),
        entry(1, '青空アンサンブル', 740, 760),
      ],
    }),
    stage(3, 1, 'サブステージ', {
      progressStatus: 'not_started',
      nextEntryPosition: 0,
      nextPerformancePosition: 0,
      entries: [
        entry(0, '四季の歌', 780, 800),
        entry(1, 'ポラリス', 800, 820),
      ],
    }),
    stage(4, 1, 'ホール', {
      progressStatus: 'completed',
      entries: [entry(0, 'クロージング', 720, 740, {
        status: 'completed',
        actualStartedAt: '2026-11-28T03:04:00Z',
        actualEndedAt: '2026-11-28T03:21:00Z',
      })],
    }),
    stage(5, 0, '長い名称の例', {
      progressStatus: 'in_progress',
      currentEntryPosition: 0,
      nextEntryPosition: 1,
      nextPerformancePosition: 1,
      entries: [
        entry(0, '星降る夜に歌うハーモニー合唱団 MidnightHarmonyWithoutAnySpaces', 720, 740, {
          status: 'in_progress', actualStartedAt: '2026-11-27T03:02:00Z',
        }),
        entry(1, 'スカイライン', 740, 760),
        entry(2, '星をつなぐ歌声 SingAcrossATimelessSkyWithoutAnySpaces', 760, 780),
      ],
    }),
    stage(6, 0, '休憩中の例', {
      progressStatus: 'in_progress',
      currentEntryPosition: 0,
      nextEntryPosition: 1,
      nextPerformancePosition: 1,
      entries: [
        entry(0, '休憩', 720, 735, {
          kind: 'break', status: 'in_progress', actualStartedAt: '2026-11-27T03:00:00Z',
        }),
        entry(1, 'アフタヌーン・コーラス', 735, 755),
      ],
    }),
  ],
})
