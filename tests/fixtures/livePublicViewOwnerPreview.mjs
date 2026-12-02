import { createPublicLiveFixture, publicLiveFixtureId } from './publicLiveTimetable.mjs'

const eventId = 'public-view-demo'
const liveId = '10000000-0000-4000-8000-000000000001'
const workspaceId = '20000000-0000-4000-8000-000000000001'
const userId = '30000000-0000-4000-8000-000000000001'
const user = { id: userId, email: 'owner@fixture.invalid', aud: 'authenticated', role: 'authenticated' }
const sample = createPublicLiveFixture()
const jwtPart = value => Buffer.from(JSON.stringify(value)).toString('base64url')

export const createLivePublicViewOwnerPreview = () => {
  let progressEnabled = false
  let publicViewEnabled = false
  let managementRevision = 1n
  const expiresAt = Math.floor(Date.now() / 1000) + 86_400
  const accessToken = [
    jwtPart({ alg: 'HS256', typ: 'JWT' }),
    jwtPart({ sub: userId, role: user.role, exp: expiresAt }),
    'local-preview',
  ].join('.')
  const session = {
    user,
    access_token: accessToken,
    refresh_token: 'local-preview',
    token_type: 'bearer',
    expires_at: expiresAt,
    expires_in: 86_400,
  }
  const authorized = headers => headers.authorization === `Bearer ${accessToken}`
  const readPublic = id => progressEnabled && publicViewEnabled && id === publicLiveFixtureId
    ? { ...sample, live: { ...sample.live, managementRevision: String(managementRevision) } }
    : null
  const ownerRead = () => ({
    publicViewEnabled,
    timetable: {
      status: 'ok',
      permissions: { role: 'owner', canManage: true },
      live: {
        ...sample.live,
        liveId, workspaceId, eventId,
        eventDays: sample.live.eventDays.map(day => ({
          ...day, sourceEventDayId: `day-${day.position}`, label: null,
        })),
        sourceRevision: '1',
        sourceSnapshotFingerprint: 'a'.repeat(64),
        managementRevision: String(managementRevision),
        isPublished: progressEnabled,
        createdAt: '2026-11-27T00:00:00Z',
        updatedAt: '2026-11-27T00:00:00Z',
      },
      operators: [],
      stages: sample.stages.map(stage => ({
        ...stage,
        stageId: `40000000-0000-4000-8000-00000000000${stage.position}`,
        sourceEventDayId: `day-${stage.eventDayPosition}`,
        sourceStageId: `stage-${stage.position}`,
        canOperate: true,
        sections: stage.sections.map(section => ({ ...section, sourceSectionId: `section-${section.position}` })),
        entries: stage.entries.map(entry => ({
          ...entry,
          sourceScheduleItemId: `item-${stage.position}-${entry.position}`,
          sourceSectionId: null,
          afterSectionId: null,
          startedBy: entry.actualStartedAt ? userId : null,
          endedBy: entry.actualEndedAt ? userId : null,
        })),
      })),
    },
  })

  const rpc = (name, input, headers) => {
    if (name === 'load_live_timetable_public') return [200, readPublic(input.p_public_id)]
    if (!authorized(headers)) return [403, { code: '42501' }]
    if (name === 'find_live_timetable_for_event_authorized') {
      const requestedEvent = input.p_event_id
      return [200, {
        status: 'ok', workspaceId, eventId: requestedEvent,
        eventName: requestedEvent === eventId ? sample.live.eventName : '別の合成イベント',
        sourceRevision: '1', liveId: requestedEvent === eventId ? liveId : null,
      }]
    }
    if (input.p_live_id !== liveId) return [404, { code: 'P0002' }]
    if (name === 'load_live_timetable_authorized_with_public_view') return [200, ownerRead()]
    if (name === 'list_live_timetable_operator_candidates') return [200, { status: 'ok', liveId, candidates: [] }]
    const changingProgress = name === 'set_live_timetable_publication'
    if (!changingProgress && name !== 'set_live_timetable_public_view') return [404, { code: 'PGRST202' }]
    if (input.p_expected_management_revision !== String(managementRevision)) return [409, { code: '40001' }]
    if (!changingProgress && input.p_enabled && !progressEnabled) return [409, { code: '55000' }]
    const nextProgress = changingProgress ? input.p_published : progressEnabled
    const nextPublic = nextProgress && (changingProgress ? publicViewEnabled : input.p_enabled)
    if (nextProgress !== progressEnabled || nextPublic !== publicViewEnabled) managementRevision += 1n
    progressEnabled = nextProgress
    publicViewEnabled = nextPublic
    return [200, {
      status: 'ok', liveId, isPublished: progressEnabled, projectionVersion: '1',
      managementRevision: String(managementRevision),
      ...(changingProgress ? {} : { publicViewEnabled }),
    }]
  }

  return {
    entryUrl: '/__live-owner-preview',
    html: `<!doctype html><meta charset="utf-8"><script>
      localStorage.setItem('sb-127-auth-token', ${JSON.stringify(JSON.stringify(session))})
      location.replace('/#live=${eventId}')
    </script>`,
    get(path, headers) {
      if (!authorized(headers)) return [403, { code: '42501' }]
      switch (path) {
        case '/auth/v1/user':
          return [200, user]
        case '/rest/v1/profiles':
          return [200, [{ user_id: userId, display_name: '合成Owner' }]]
        case '/rest/v1/workspace_members':
          return [200, [{ user_id: userId, workspace_id: workspaceId, role: 'owner' }]]
        case '/rest/v1/workspaces':
          return [200, [{ id: workspaceId, name: '合成Workspace' }]]
        default:
          return [404, { code: 'PGRST202' }]
      }
    },
    rpc,
  }
}
