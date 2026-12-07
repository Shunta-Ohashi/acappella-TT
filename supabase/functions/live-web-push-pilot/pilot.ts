import { timingSafeEqual } from 'node:crypto'
import { normalizeLiveTimetableUuid } from '../../../src/live/liveTimetableId.ts'
import {
  createLivePushClickUrl,
  isLivePushPosition,
  isLivePushProjectionVersion,
} from '../../../src/live/liveWebPushRoute.ts'

export interface PushSubscriptionData {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

export interface PilotConfig {
  origin: string
  publicId: string
  operatorId: string
  enrollmentCode: string
  vapidPublicKey: string
}

interface TestPush {
  id: string
  url: string
  expiresAt: number
  leaseUntil: number
}

type SendResult = Response | 'waiting' | 'stopped'

export interface PilotDependencies {
  config?: PilotConfig
  authenticate: (token: string) => Promise<string | undefined>
  rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>
  send: (subscription: PushSubscriptionData, push: TestPush) => Promise<SendResult>
}

const managementTokenPattern = /^[0-9a-f]{64}$/u
const base64url = /^[A-Za-z0-9_-]+$/u
const pushTimeoutMs = 8000

function readSendTtl(push: TestPush): number | 'waiting' | 'stopped' {
  const now = Date.now()
  const ttl = Math.floor((push.expiresAt - now) / 1000)
  if (!Number.isFinite(ttl) || ttl < 1 || !Number.isFinite(push.leaseUntil)) return 'stopped'
  return push.leaseUntil - now <= pushTimeoutMs ? 'waiting' : ttl
}

export async function dispatchPilotPush(
  endpoint: string,
  push: TestPush,
  prepare: (ttl: number) => RequestInit,
  send = fetch,
): Promise<SendResult> {
  const ttl = readSendTtl(push)
  if (typeof ttl !== 'number') return ttl
  const request = prepare(ttl)
  const headers = new Headers(request.headers)
  // Preparing and encrypting a request can take time after the initial claim check.
  const currentTtl = readSendTtl(push)
  if (typeof currentTtl !== 'number') return currentTtl
  headers.set('TTL', String(currentTtl))
  return send(endpoint, { ...request, headers, signal: AbortSignal.timeout(pushTimeoutMs) })
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined

export const readPushEndpoint = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    const url = new URL(value)
    if (value !== url.href || url.protocol !== 'https:' || url.port || url.username ||
      url.password || url.hash || url.search) return undefined
    const isFcm = url.hostname === 'fcm.googleapis.com' && /^\/fcm\/send\/[^/]+$/u.test(url.pathname)
    const isApple = /^[a-z0-9-]+\.push\.apple\.com$/u.test(url.hostname) && url.pathname !== '/'
    if (isFcm || isApple) return url.href
  } catch {
    return undefined
  }
}

export const readSubscription = (value: unknown): PushSubscriptionData | undefined => {
  const item = record(value)
  const keys = record(item?.keys)
  const endpoint = readPushEndpoint(item?.endpoint)
  if (endpoint && typeof keys?.p256dh === 'string' && keys.p256dh.length === 87 &&
    keys.p256dh.startsWith('B') && base64url.test(keys.p256dh) &&
    typeof keys.auth === 'string' && keys.auth.length === 22 && base64url.test(keys.auth)) {
    return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }
  }
}

const readJson = async (request: Request): Promise<Record<string, unknown> | undefined> => {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return undefined
  if (!request.body) return undefined
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let length = 0
  let body = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > 4096) {
        await reader.cancel()
        return undefined
      }
      body += decoder.decode(chunk.value, { stream: true })
    }
    return record(JSON.parse(body + decoder.decode()))
  } catch {
    return undefined
  } finally {
    reader.releaseLock()
  }
}

const encoder = new TextEncoder()
const equalCode = (value: unknown, expected: string) => {
  if (typeof value !== 'string' || value.length !== expected.length) return false
  const left = encoder.encode(value)
  const right = encoder.encode(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

const hashToken = async (token: string) => {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export const readPilotConfig = (
  env: (key: string) => string | undefined,
): PilotConfig | undefined => {
  const origin = env('LIVE_PUSH_PILOT_ORIGIN')
  const publicId = normalizeLiveTimetableUuid(env('LIVE_PUSH_PILOT_PUBLIC_ID'))
  const operatorId = normalizeLiveTimetableUuid(env('LIVE_PUSH_PILOT_OPERATOR_ID'))
  const enrollmentCode = env('LIVE_PUSH_PILOT_ENROLLMENT_CODE')
  const vapidPublicKey = env('LIVE_PUSH_VAPID_PUBLIC_KEY')
  if (!origin || !publicId || !operatorId || !enrollmentCode || !managementTokenPattern.test(enrollmentCode) ||
    !vapidPublicKey || !/^B[A-Za-z0-9_-]{86}$/u.test(vapidPublicKey)) return undefined
  try {
    const url = new URL(origin)
    if (url.origin !== origin || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) return undefined
    return { origin, publicId, operatorId, enrollmentCode, vapidPublicKey }
  } catch {
    return undefined
  }
}

const getRetryAt = (value: string | null) => {
  if (value === null) return null
  const retryAt = /^\d{1,9}$/u.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value)
  return Number.isFinite(retryAt) ? new Date(retryAt).toISOString() : null
}

const deliverTest = async (
  deps: PilotDependencies,
  config: PilotConfig,
  input: Record<string, unknown>,
  target: { dayPosition: number; stagePosition: number; projectionVersion: string },
  args: Record<string, unknown>,
  token: string | undefined,
) => {
  if (!token || await deps.authenticate(token) !== config.operatorId) return { status: 401, body: { code: 'unauthorized' } }
  const deviceId = normalizeLiveTimetableUuid(input.deviceId)
  const notificationId = normalizeLiveTimetableUuid(input.notificationId)
  if (!deviceId || !notificationId) return { status: 400, body: { code: 'invalid_request' } }

  const deliveryArgs = { p_device_id: deviceId, p_notification_id: notificationId }
  const claim = record(await deps.rpc('claim_live_push_pilot_test', {
    ...args, ...deliveryArgs, p_actor_id: config.operatorId,
  }))
  if (!claim || typeof claim.status !== 'string') throw new Error('Invalid claim result')
  if (claim.status !== 'claimed') {
    return {
      status: claim.status === 'rate_limited' ? 429 : 200,
      body: { status: claim.status, nextAttemptAt: claim.nextAttemptAt,
        ...(claim.status === 'no_candidate' ? { candidates: 0 } : {}) },
    }
  }
  const subscription = readSubscription(claim.subscription)
  const push = {
    id: notificationId,
    url: createLivePushClickUrl(config.origin, config.publicId, target),
    expiresAt: typeof claim.expiresAt === 'string' ? Date.parse(claim.expiresAt) : NaN,
    leaseUntil: typeof claim.leaseUntil === 'string' ? Date.parse(claim.leaseUntil) : NaN,
  }
  const waiting = { status: 200, body: { status: 'waiting', nextAttemptAt: claim.leaseUntil } }
  const ttl = subscription ? readSendTtl(push) : 'stopped'
  let outcome = 'stopped'
  let retryAt: string | null = null
  // Leave a spent attempt with too little lease time for the next invocation to recover.
  if (ttl === 'waiting') return waiting
  if (subscription && typeof ttl === 'number') {
    try {
      const response = await deps.send(subscription, push)
      if (response === 'waiting') return waiting
      if (response !== 'stopped') {
        if (response.ok) outcome = 'accepted'
        else if (response.status === 404 || response.status === 410) outcome = 'invalidated'
        else if (response.status === 429 || response.status >= 500) {
          outcome = 'retry'
          retryAt = getRetryAt(response.headers.get('retry-after'))
          if (response.status === 429 && !retryAt) outcome = 'stopped'
        }
        await response.body?.cancel().catch(() => {})
      }
    } catch {
      outcome = 'retry'
    }
  }
  const status = await deps.rpc('finish_live_push_pilot_test', {
    ...deliveryArgs, p_attempt: claim.attempt, p_outcome: outcome, p_retry_at: retryAt,
  })
  return { status: 200, body: { status, candidates: 1, attempt: claim.attempt } }
}

export const handlePilotRequest = async (request: Request, deps: PilotDependencies): Promise<Response> => {
  const { config } = deps
  const origin = request.headers.get('origin')
  const allowedOrigin = !!config && origin === config.origin
  const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' })
  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', config.origin)
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
    headers.set('Access-Control-Allow-Headers', 'apikey, content-type')
  }
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers })
  if (request.method === 'OPTIONS' && allowedOrigin) return new Response(null, { status: 204, headers })
  if (!config || (origin !== null && !allowedOrigin)) return reply({ code: 'unavailable' }, 404)
  if (request.method !== 'POST') return reply({ code: 'invalid_request' }, 405)
  const input = await readJson(request)
  if (!input || input.publicId !== config.publicId) return reply({ code: 'unavailable' }, 404)
  if (input.action === 'config' && allowedOrigin) return reply({ vapidPublicKey: config.vapidPublicKey })
  const { projectionVersion, dayPosition, stagePosition } = input
  if (!isLivePushProjectionVersion(projectionVersion) ||
    !isLivePushPosition(dayPosition) || !isLivePushPosition(stagePosition)) return reply({ code: 'invalid_request' }, 400)
  const target = { dayPosition, stagePosition, projectionVersion }
  const args = { p_public_id: config.publicId, p_projection_version: projectionVersion,
    p_day: dayPosition, p_stage: stagePosition }

  try {
    if (input.action === 'send_test' && origin === null) {
      const token = /^Bearer (\S+)$/u.exec(request.headers.get('authorization') ?? '')?.[1]
      const result = await deliverTest(deps, config, input, target, args, token)
      return reply(result.body, result.status)
    }
    if (!allowedOrigin || typeof input.token !== 'string' || !managementTokenPattern.test(input.token) ||
      (input.action !== 'register' && input.action !== 'unregister' && input.action !== 'status')) {
      return reply({ code: 'invalid_request' }, 400)
    }
    let subscription: PushSubscriptionData | undefined
    if (input.action === 'register') {
      if (!equalCode(input.enrollmentCode, config.enrollmentCode)) return reply({ code: 'enrollment_denied' }, 403)
      subscription = readSubscription(input.subscription)
      if (!subscription) return reply({ code: 'invalid_subscription' }, 400)
    }
    const result = await deps.rpc('manage_live_push_pilot', {
      ...args, p_action: input.action, p_token_hash: await hashToken(input.token),
      p_endpoint: subscription?.endpoint ?? readPushEndpoint(input.endpoint) ?? null,
      p_p256dh: subscription?.keys.p256dh ?? null, p_auth_secret: subscription?.keys.auth ?? null,
    })
    return reply(result)
  } catch {
    return reply({ code: 'temporary_failure' }, 503)
  }
}
