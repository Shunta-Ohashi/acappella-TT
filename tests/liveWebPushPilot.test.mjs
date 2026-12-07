import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { renderToStaticMarkup } from 'react-dom/server'
import * as jsxRuntime from 'react/jsx-runtime'
import ts from 'typescript'
import {
  changeLivePushRegistration, readLivePushRegistrations, readLivePushRegistrationStatus,
} from '../src/live/liveWebPushClient.ts'
import {
  createLivePushClickUrl, readLiveHomeLink, readLivePushStage, resolveLivePushStage,
} from '../src/live/liveWebPushRoute.ts'
import {
  dispatchPilotPush, handlePilotRequest, readPilotConfig, readPushEndpoint,
} from '../supabase/functions/live-web-push-pilot/pilot.ts'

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

const clientConfig = { supabaseUrl: origin, supabasePublishableKey: 'synthetic' }
const clientTarget = { ...target, publicId, token }
const registerRequest = { ...clientTarget, action: 'register', enrollmentCode, subscription }
const unregisterRequest = { ...clientTarget, action: 'unregister' }
const storedTargets = () => readLivePushRegistrations(publicId)

function mockRegistrationClient(t, reply) {
  const entries = new Map()
  const storage = {
    get length() { return entries.size },
    key: index => [...entries.keys()][index] ?? null,
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  }
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const queues = new Map()
  t.mock.getter(globalThis, 'navigator', () => ({ locks: {
    request: (key, callback) => {
      const result = (queues.get(key) ?? Promise.resolve()).then(callback)
      queues.set(key, result.catch(() => {}))
      return result
    },
  } }))
  t.mock.method(globalThis, 'fetch', async (_url, options) => Response.json(await reply(JSON.parse(options.body))))
  return storage
}

test('登録は応答が失われても公開停止後の解除情報を残す', async t => {
  let registered = false
  mockRegistrationClient(t, request => {
    if (request.action === 'register') {
      assert.deepEqual(storedTargets(), [target], '解除情報を送信前に保存する')
      registered = true
      throw new Error('response lost after commit')
    }
    assert.equal(request.action, 'unregister')
    assert.equal(registered, true)
    registered = false
    return { registered }
  })
  await assert.rejects(changeLivePushRegistration(clientConfig, registerRequest), /response lost/)
  assert.deepEqual(storedTargets(), [target])
  await changeLivePushRegistration(clientConfig, unregisterRequest)
  assert.equal(registered, false)
  assert.deepEqual(storedTargets(), [])
})

test('登録を拒否されたときは新規の解除情報だけを取り除く', async t => {
  mockRegistrationClient(t, request => request.action === 'status'
    ? { registered: true, subscriptionCurrent: true }
    : { code: 'enrollment_denied' })
  await changeLivePushRegistration(clientConfig, registerRequest)
  assert.deepEqual(storedTargets(), [])
  await readLivePushRegistrationStatus(clientConfig, clientTarget, subscription.endpoint)
  assert.deepEqual(storedTargets(), [target], '旧クライアントで欠けた解除情報を登録状態から復元する')
  await changeLivePushRegistration(clientConfig, registerRequest)
  assert.deepEqual(storedTargets(), [target])
})

test('解除情報を保存できない場合はサーバーに登録しない', async t => {
  const storage = mockRegistrationClient(t, () => assert.fail('registration must not reach the server'))
  storage.setItem = () => { throw new Error('storage unavailable') }
  await assert.rejects(changeLivePushRegistration(clientConfig, registerRequest), /Unable to save Live Push/)
})

test('同じStageの再登録は解除応答を待つ。別のStageの登録は並行できる', async t => {
  const removeStarted = Promise.withResolvers()
  const finishRemoval = Promise.withResolvers()
  const registered = new Set()
  mockRegistrationClient(t, async request => {
    if (request.action === 'unregister') {
      registered.delete(request.stagePosition)
      removeStarted.resolve()
      await finishRemoval.promise
      return { registered: false }
    }
    registered.add(request.stagePosition)
    return { registered: true }
  })
  await changeLivePushRegistration(clientConfig, registerRequest)
  const removing = changeLivePushRegistration(clientConfig, unregisterRequest)
  await removeStarted.promise
  const registering = changeLivePushRegistration(clientConfig, registerRequest)
  const otherStage = { ...target, stagePosition: target.stagePosition + 1 }
  await changeLivePushRegistration(clientConfig, { ...registerRequest, ...otherStage })
  assert.deepEqual([...registered], [otherStage.stagePosition])
  finishRemoval.resolve()
  await Promise.all([removing, registering])
  assert.deepEqual([...registered], [otherStage.stagePosition, target.stagePosition])
  assert.deepEqual(storedTargets(), [otherStage, target])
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

test('配送確保の応答が遅れた場合はリースと通知期限の境界で送信を止める', async t => {
  const claimAt = Date.parse('2026-12-07T00:00:00Z')
  const leaseUntil = new Date(claimAt + 20000).toISOString()
  let now = claimAt
  t.mock.method(Date, 'now', () => now)
  for (const [claimDelay, expiresAfter, status] of [
    [11999, 180000, 'accepted'],
    [12000, 180000, 'waiting'],
    [20001, 180000, 'waiting'],
    [2000, 3000, 'accepted'],
    [2001, 3000, 'stopped'],
    [3001, 3000, 'stopped'],
  ]) {
    now = claimAt
    const calls = []
    const result = await call('send_test', { deviceId, notificationId }, {
      authenticate: () => operatorId,
      async rpc(name, args) {
        if (name === 'claim_live_push_pilot_test') {
          now += claimDelay
          return { status: 'claimed', attempt: 2, leaseUntil, subscription,
            expiresAt: new Date(claimAt + expiresAfter).toISOString() }
        }
        assert.equal(name, 'finish_live_push_pilot_test')
        assert.equal(args.p_attempt, 2)
        calls.push(args.p_outcome)
        return args.p_outcome
      },
      send: () => { calls.push('send'); return new Response(null, { status: 201 }) },
    }, { authorization: 'Bearer synthetic-jwt' })
    const body = await result.json()
    assert.equal(body.status, status)
    if (status === 'waiting') assert.equal(body.nextAttemptAt, leaseUntil)
    const expectedCalls = { accepted: ['send', 'accepted'], waiting: [], stopped: ['stopped'] }
    assert.deepEqual(calls, expectedCalls[status])
  }
})

test('暗号化準備で時間が進んだ後はHTTP送信直前にリースと残りTTLを再確認する', async t => {
  const claimAt = Date.parse('2026-12-07T00:00:00Z')
  const leaseUntil = claimAt + 20000
  let now = claimAt
  t.mock.method(Date, 'now', () => now)
  for (const { startsAfter, prepTime, expiresAfter, status, sentTtl } of [
    { startsAfter: 0, prepTime: 1500, expiresAfter: 8000, status: 'accepted', sentTtl: '6' },
    { startsAfter: 0, prepTime: 1001, expiresAfter: 1000, status: 'stopped' },
    { startsAfter: 11999, prepTime: 1, expiresAfter: 180000, status: 'waiting' },
    { startsAfter: 11999, prepTime: 8200, expiresAfter: 180000, status: 'waiting' },
  ]) {
    now = claimAt + startsAfter
    const calls = []
    const result = await call('send_test', { deviceId, notificationId }, {
      authenticate: () => operatorId,
      rpc(name, args) {
        if (name === 'claim_live_push_pilot_test') {
          return { status: 'claimed', attempt: 2, subscription,
            leaseUntil: new Date(leaseUntil).toISOString(), expiresAt: new Date(claimAt + expiresAfter).toISOString() }
        }
        assert.equal(name, 'finish_live_push_pilot_test')
        calls.push(['finish', args.p_outcome])
        return args.p_outcome
      },
      send: (device, push) => dispatchPilotPush(device.endpoint, push, ttl => {
        now += prepTime
        return { method: 'POST', headers: { TTL: String(ttl) } }
      }, (endpoint, options) => {
        assert.equal(endpoint, subscription.endpoint)
        calls.push(['send', options.headers.get('TTL')])
        return new Response(null, { status: 201 })
      }),
    }, { authorization: 'Bearer synthetic-jwt' })
    const body = await result.json()
    assert.equal(body.status, status)
    if (status === 'waiting') assert.equal(body.nextAttemptAt, new Date(leaseUntil).toISOString())
    const expectedCalls = { accepted: [['send', sentTtl], ['finish', 'accepted']], waiting: [], stopped: [['finish', 'stopped']] }
    assert.deepEqual(calls, expectedCalls[status])
  }
})

test('初回の通知準備に失敗すると案内を表示し、再試行が成功すると登録に進める', async () => {
  const file = new URL('../src/components/LivePushRegistration.tsx', import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  })
  const state = []
  let index = 0
  let mountEffect
  let onFocus
  let key
  let workerFailed = true
  let workerPath = '/other-worker.js'
  const exports = {}
  const modules = {
    react: {
      useState(initial) {
        const slot = index++
        if (!(slot in state)) state[slot] = initial
        return [state[slot], next => { state[slot] = typeof next === 'function' ? next(state[slot]) : next }]
      },
      useRef: current => ({ current }),
      useEffect: effect => { mountEffect ??= effect },
    },
    'react/jsx-runtime': jsxRuntime,
    '../live/liveTimetableRouting.ts': {},
    '../live/liveWebPushClient.ts': {
      requestLivePush: async () => ({ vapidPublicKey: key }),
      async registerLivePushWorker() {
        if (workerFailed) throw new Error('Synthetic Service Worker registration failure')
        return { active: { scriptURL: `${origin}${workerPath}` },
          pushManager: { getSubscription: async () => null } }
      },
      readLivePushToken: () => undefined,
    },
  }
  runInNewContext(outputText, {
    exports, require: name => modules[name], URL, location: { origin },
    navigator: { locks: {}, serviceWorker: {} },
    window: { isSecureContext: true, Notification: {}, PushManager: {}, addEventListener: (_, run) => { onFocus = run } },
  })
  const render = () => {
    index = 0
    return renderToStaticMarkup(exports.LivePushRegistration({ config: clientConfig, publicId, ...target }))
  }
  const settled = () => new Promise(resolve => setImmediate(resolve))
  assert.equal(render(), '')
  mountEffect()
  await settled()
  assert.equal(render(), '', '試験対象外ではパネルを出さない')
  key = vapidPublicKey
  onFocus()
  await settled()
  assert.match(render(), /role="status">通知を準備できません。/u)
  assert.doesNotMatch(render(), /このStageの通知を受け取る/u)
  workerFailed = false
  onFocus()
  await settled()
  assert.match(render(), /role="status">通知を準備できません。/u)
  assert.doesNotMatch(render(), /このStageの通知を受け取る/u)
  workerPath = '/live-push-worker.js'
  onFocus()
  await settled()
  assert.match(render(), /このStageの通知を受け取る/u)
  assert.doesNotMatch(render(), /通知を準備できません/u)
})

test('Service WorkerはURLSearchParams.sizeがなくても安全な公開リンクだけを開く', async () => {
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
  class URLWithoutSearchParamsSize extends URL {
    get searchParams() {
      const params = super.searchParams
      return { get: params.get.bind(params), getAll: params.getAll.bind(params), keys: params.keys.bind(params) }
    }
  }
  runInNewContext(readFileSync(new URL('../public/live-push-worker.js', import.meta.url), 'utf8'),
    { self: worker, URL: URLWithoutSearchParamsSize, Date })
  handlers.get('push')({
    waitUntil, data: { json: () => ({ kind: 'pilot-test', id: notificationId, url: href, expiresAt: Date.now() + 10000 }) },
  })
  await pending
  assert.equal(notifications[0][1].tag, notificationId)
  handlers.get('notificationclick')({ waitUntil, notification: { close() {}, data: notifications[0][1].data } })
  await pending
  assert.deepEqual(navigated, [href])
  const [path, hash] = href.split('#')
  for (const url of [href.replace(origin, 'https://different.example.test'), `${path}&extra=1#${hash}`, `${path}&day=1#${hash}`]) {
    pending = undefined
    handlers.get('notificationclick')({ waitUntil, notification: { close() {}, data: { url } } })
    assert.equal(pending, undefined)
  }
  assert.deepEqual(navigated, [href])
  const reused = []
  worker.clients.matchAll = () => [{ url: href, postMessage: message => reused.push(message.type), focus: () => {} }]
  handlers.get('notificationclick')({ waitUntil, notification: { close() {}, data: { url: href } } })
  await pending
  assert.deepEqual(reused, ['live-push-reload'])
})
