import { createClient } from '@supabase/supabase-js'
// @ts-types="npm:@types/web-push@3.6.4"
import webPush from 'web-push'
import { handlePilotRequest, readPilotConfig } from './pilot.ts'

interface EdgeRuntime {
  env: { get: (name: string) => string | undefined }
  serve: (handler: (request: Request) => Response | Promise<Response>) => void
}

const runtime = (globalThis as unknown as { Deno: EdgeRuntime }).Deno
const env = (key: string) => runtime.env.get(key)
const supabaseUrl = env('SUPABASE_URL')
const serviceRole = env('SUPABASE_SERVICE_ROLE_KEY')
const anonKey = env('SUPABASE_ANON_KEY')
const vapidPrivateKey = env('LIVE_PUSH_VAPID_PRIVATE_KEY')
const vapidSubject = env('LIVE_PUSH_VAPID_SUBJECT')
const config = readPilotConfig(env)
const backend = supabaseUrl && serviceRole && createClient(supabaseUrl, serviceRole, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const auth = supabaseUrl && anonKey && createClient(supabaseUrl, anonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const vapid = config && vapidPrivateKey && vapidSubject
  ? { subject: vapidSubject, publicKey: config.vapidPublicKey, privateKey: vapidPrivateKey }
  : undefined

runtime.serve(request => handlePilotRequest(request, {
  config: backend && auth && vapid ? config : undefined,
  async authenticate(token) {
    if (!auth) return undefined
    const { data, error } = await auth.auth.getUser(token)
    return error ? undefined : data.user?.id
  },
  async rpc(name, args) {
    if (!backend) throw new Error('Pilot backend unavailable')
    const { data, error } = await backend.rpc(name, args)
    if (error) throw new Error('Pilot database operation failed')
    return data
  },
  async send(subscription, push) {
    if (!vapid) throw new Error('VAPID is not configured')
    const ttl = Math.floor((push.expiresAt - Date.now()) / 1000)
    if (ttl < 1) return new Response(null, { status: 400 })
    const details = webPush.generateRequestDetails(subscription, JSON.stringify({
      kind: 'pilot-test', id: push.id, url: push.url, expiresAt: push.expiresAt,
      body: 'アカペラTTのテスト通知です',
    }), { vapidDetails: vapid, TTL: ttl, topic: push.id.replaceAll('-', ''), contentEncoding: 'aes128gcm' })
    return fetch(subscription.endpoint, {
      method: details.method,
      headers: new Headers(Object.entries(details.headers).map(([name, value]) => [name, String(value)])),
      body: details.body ? new Uint8Array(details.body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
  },
}))
