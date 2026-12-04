import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { resolveCloudConfig } from '../src/cloud/cloudConfig.ts'
import { normalizeLiveTimetableUuid } from '../src/live/liveTimetableId.ts'
import { isLivePushPosition, isLivePushProjectionVersion } from '../src/live/liveWebPushRoute.ts'

const { values } = parseArgs({ options: {
  'public-id': { type: 'string' },
  'device-id': { type: 'string' },
  'projection-version': { type: 'string' },
  day: { type: 'string' },
  stage: { type: 'string' },
  'notification-id': { type: 'string' },
} })
const publicId = normalizeLiveTimetableUuid(values['public-id'])
const deviceId = normalizeLiveTimetableUuid(values['device-id'])
const notificationId = normalizeLiveTimetableUuid(values['notification-id'] ?? randomUUID())
const projectionVersion = values['projection-version']
const dayPosition = Number(values.day)
const stagePosition = Number(values.stage)
const config = resolveCloudConfig({
  supabaseUrl: process.env.LIVE_PUSH_SUPABASE_URL,
  supabasePublishableKey: process.env.LIVE_PUSH_SUPABASE_PUBLISHABLE_KEY,
})
const token = process.env.LIVE_PUSH_OPERATOR_ACCESS_TOKEN
const apiOrigin = config.status === 'enabled' ? new URL(config.supabaseUrl) : undefined
const dedicatedTarget = apiOrigin?.origin === 'https://sqrbioyjhxoehbmacujf.supabase.co' ||
  (apiOrigin?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(apiOrigin.hostname))
if (!publicId || !deviceId || !notificationId || !isLivePushProjectionVersion(projectionVersion) ||
  !isLivePushPosition(dayPosition) || !isLivePushPosition(stagePosition) ||
  !/^\d+$/u.test(values.day ?? '') || !/^\d+$/u.test(values.stage ?? '') || !dedicatedTarget || !token) {
  console.error('専用SupabaseのURL・公開鍵・運営者アクセストークンと、試験対象の引数を指定してください。')
  process.exit(1)
}

// Show the identifier before attempting the request so a timeout can be retried with the same ID.
console.log(JSON.stringify({ notificationId }))
try {
  const response = await fetch(new URL('/functions/v1/live-web-push-pilot', config.supabaseUrl), {
    method: 'POST',
    headers: {
      apikey: config.supabasePublishableKey,
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      action: 'send_test', publicId, deviceId, notificationId, projectionVersion, dayPosition, stagePosition,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  })
  const { code, status, candidates, attempt, nextAttemptAt } = await response.json()
  console.log(JSON.stringify({ httpStatus: response.status, code, status, candidates, attempt, nextAttemptAt }))
  if (!response.ok) process.exitCode = 1
} catch {
  console.error('送信結果を確認できませんでした。再試行する場合は同じ通知IDを指定してください。')
  process.exitCode = 1
}
