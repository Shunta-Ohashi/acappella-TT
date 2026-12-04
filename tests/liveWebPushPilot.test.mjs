import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import {
  createLivePushClickUrl, readLiveHomeLink, readLivePushStage, resolveLivePushStage,
} from '../src/live/liveWebPushRoute.ts'
import { handlePilotRequest, readPilotConfig, readPushEndpoint } from '../supabase/functions/live-web-push-pilot/pilot.ts'

const origin = 'https://pilot.example.test'
const publicId = '9aa2e973-d9ad-43c1-af5f-f42dd6e224f4'
const deviceId = '9fe3272b-3393-4cd5-beb2-188dc5f50d31'
const notificationId = '6f0cc341-afc4-492a-9ebc-9e310e31662d'
const operatorId = '5de45464-2bba-4aff-8b4b-524bd7cd7256'
const token = 'a'.repeat(64)
const enrollmentCode = 'b'.repeat(64)
const target = { dayPosition: 1, stagePosition: 2, projectionVersion: '9007199254740993' }
const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic',
  keys: { p256dh: 'B' + 'a'.repeat(86), auth: 'c'.repeat(22) },
}
const vapidPublicKey = subscription.keys.p256dh
const config = { origin, publicId, operatorId, enrollmentCode, vapidPublicKey }

test('通知リンクは最新の同一投影にだけ適用し、通常リンクは位置指定を持たない', () => {
  const url = new URL(createLivePushClickUrl(origin, publicId, target))
  assert.deepEqual(readLivePushStage(url.search), target)
  assert.equal(readLivePushStage('?view=live'), undefined)
  assert.equal(readLivePushStage('?view=live&day=1&stage=2'), 'invalid')
  assert.equal(readLivePushStage(url.search + '&stage=2'), 'invalid')
  assert.equal(readLivePushStage(url.search.replace(target.projectionVersion, '9223372036854775808')), 'invalid')
  const dto = { projectionVersion: target.projectionVersion, eventDays: [{ position: 1 }],
    stages: [{ eventDayPosition: 1, position: 2 }] }
  assert.deepEqual(resolveLivePushStage(dto, target), target)
  assert.equal(resolveLivePushStage({ ...dto, projectionVersion: '9007199254740992' }, target), undefined)
  assert.equal(resolveLivePushStage({ ...dto, stages: [{ eventDayPosition: 0, position: 2 }] }, target), undefined)
  assert.equal(readLiveHomeLink(origin, url.href), `${origin}/?view=live#${publicId}`)
  assert.equal(readLiveHomeLink(origin, url.href.replace(origin, 'https://different.example.test')), undefined)
})

test('試験の公開範囲は固定 origin と合成 Event に制限する', async () => {
  const values = {
    LIVE_PUSH_PILOT_ORIGIN: origin, LIVE_PUSH_PILOT_PUBLIC_ID: publicId, LIVE_PUSH_PILOT_OPERATOR_ID: operatorId,
    LIVE_PUSH_PILOT_ENROLLMENT_CODE: enrollmentCode, LIVE_PUSH_VAPID_PUBLIC_KEY: vapidPublicKey,
  }
  assert.deepEqual(readPilotConfig(name => values[name]), config)
  assert.equal(readPilotConfig(name => name === 'LIVE_PUSH_PILOT_ORIGIN' ? origin + '/' : values[name]), undefined)
  assert.equal(readPushEndpoint(subscription.endpoint), subscription.endpoint)
  assert.equal(readPushEndpoint('https://web.push.apple.com/synthetic'), 'https://web.push.apple.com/synthetic')
  assert.equal(readPushEndpoint('https://example.test/synthetic'), undefined)
  assert.equal(readPushEndpoint('https://fcm.googleapis.com:8443/fcm/send/synthetic'), undefined)
  const denied = await handlePilotRequest(new Request(`${origin}/pilot`, {
    method: 'POST', headers: { origin: 'https://different.example.test', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'config', publicId }),
  }), { config })
  assert.equal(denied.status, 404)
  assert.equal(denied.headers.get('access-control-allow-origin'), null)
})

const call = (action, fields, deps, headers = { origin }) => handlePilotRequest(new Request(`${origin}/pilot`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ action, publicId, ...target, ...fields }),
}), { config, ...deps })

test('匿名登録と解除は端末管理トークンをハッシュ化して保持する', async () => {
  const calls = []
  const deps = { rpc: (name, args) => {
    calls.push({ name, args })
    return { registered: args.p_action === 'register' }
  } }
  const denied = await call('register', { subscription, token }, deps)
  assert.equal(denied.status, 403)
  assert.equal(calls.length, 0)
  const registered = await call('register', { subscription, token, enrollmentCode }, deps)
  assert.deepEqual(await registered.json(), { registered: true })
  const removed = await call('unregister', { token }, deps)
  assert.deepEqual(await removed.json(), { registered: false })
  assert.equal(calls[0].args.p_token_hash, calls[1].args.p_token_hash)
  assert.match(calls[0].args.p_token_hash, /^[0-9a-f]{64}$/u)
  assert.notEqual(calls[0].args.p_token_hash, token)
  assert.equal(calls[1].args.p_endpoint, null)
})

test('テスト送信は認証後に確保した宛先のみ一度送り、外部受付を端末到達と区別する', async () => {
  const calls = []
  const done = await call('send_test', { deviceId, notificationId }, {
    authenticate: token => token === 'synthetic-jwt' ? operatorId : undefined,
    rpc: (name, args) => {
      calls.push({ name, args })
      return args.p_attempt ? 'accepted' : {
        status: 'claimed', attempt: 1, expiresAt: new Date(Date.now() + 180000).toISOString(),
        leaseUntil: new Date(Date.now() + 20000).toISOString(), subscription,
      }
    },
    send: (recipient, payload) => {
      calls.push('send')
      assert.deepEqual(recipient, subscription)
      assert.equal(payload.url, createLivePushClickUrl(origin, publicId, target))
      return new Response(null, { status: 201 })
    },
  }, { authorization: 'Bearer synthetic-jwt' })
  assert.deepEqual(await done.json(), { status: 'accepted', candidates: 1, attempt: 1 })
  assert.deepEqual(calls.map(call => call.name ?? call), ['claim_live_push_pilot_test', 'send', 'finish_live_push_pilot_test'])
  const denied = await call('send_test', { deviceId, notificationId }, {
    authenticate: () => undefined,
    rpc: () => assert.fail('unverified user reached the DB'),
  }, { authorization: 'Bearer unknown' })
  assert.equal(denied.status, 401)
})

test('配送候補がない場合は外部通信がなく、429はRetry-Afterを保存する', async () => {
  const headers = { authorization: 'Bearer pilot' }
  let result = await call('send_test', { deviceId, notificationId }, {
    authenticate: () => operatorId,
    rpc: () => ({ status: 'no_candidate' }),
    send: () => assert.fail('no candidate'),
  }, headers)
  assert.deepEqual(await result.json(), { status: 'no_candidate', candidates: 0 })
  result = await call('send_test', { deviceId, notificationId }, {
    authenticate: () => operatorId,
    rpc: (name, args) => {
      if (name === 'finish_live_push_pilot_test') {
        assert.equal(args.p_outcome, 'retry')
        assert.ok(Date.parse(args.p_retry_at) > Date.now())
        return 'retry'
      }
      return { status: 'claimed', attempt: 1, expiresAt: new Date(Date.now() + 80000).toISOString(),
        leaseUntil: new Date(Date.now() + 20000).toISOString(), subscription }
    },
    send: () => new Response(null, { status: 429, headers: { 'retry-after': '10' } }),
  }, headers)
  assert.deepEqual(await result.json(), { status: 'retry', candidates: 1, attempt: 1 })
})

test('Service Workerは同じ通知IDをtagにし、安全な公開リンクだけを開く', async () => {
  const handlers = new Map()
  const notifications = []
  const navigated = []
  const href = createLivePushClickUrl(origin, publicId, target)
  let pending
  const waitUntil = promise => { pending = promise }
  const worker = {
    location: { origin },
    addEventListener: (name, handler) => handlers.set(name, handler),
    registration: { showNotification: (...args) => { notifications.push(args) } },
    clients: { matchAll: () => [], openWindow: url => navigated.push(url) },
  }
  runInNewContext(readFileSync(new URL('../public/live-push-worker.js', import.meta.url), 'utf8'),
    { self: worker, URL, Date })
  handlers.get('push')({
    waitUntil, data: { json: () => ({ kind: 'pilot-test', id: notificationId, url: href, expiresAt: Date.now() + 10000 }) },
  })
  await pending
  assert.equal(notifications[0][1].tag, notificationId)
  handlers.get('notificationclick')({ waitUntil, notification: { close() {}, data: notifications[0][1].data } })
  await pending
  assert.deepEqual(navigated, [href])
  handlers.get('notificationclick')({
    waitUntil, notification: { close() {}, data: { url: href.replace(origin, 'https://different.example.test') } },
  })
  assert.deepEqual(navigated, [href])
  const reused = []
  worker.clients.matchAll = () => [{ url: href, postMessage: message => reused.push(message.type), focus: () => {} }]
  handlers.get('notificationclick')({ waitUntil, notification: { close() {}, data: { url: href } } })
  await pending
  assert.deepEqual(reused, ['live-push-reload'])
})
