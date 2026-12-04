import type { EnabledCloudConfig } from '../cloud/supabaseClient.ts'
import { isLivePushPosition, isLivePushProjectionVersion, type LivePushStage } from './liveWebPushRoute.ts'

const lastLinkKey = 'live-push-v1:last-public-link'
const tokenKey = 'live-push-v1:management-token'

function getLivePushStorage(key: string) {
  try { return localStorage.getItem(key) ?? undefined } catch { return undefined }
}

function setLivePushStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
    return localStorage.getItem(key) === value
  } catch {
    return false
  }
}

export const readLastLiveLink = () => getLivePushStorage(lastLinkKey)
export const rememberLiveLink = (url: string) => setLivePushStorage(lastLinkKey, url)
export const readLivePushToken = () => {
  const token = getLivePushStorage(tokenKey)
  return token && /^[0-9a-f]{64}$/u.test(token) ? token : undefined
}

const registrationPrefix = (publicId: string) => `live-push-v1:registration:${publicId}:`
const registrationKey = (publicId: string, target: LivePushStage) =>
  `${registrationPrefix(publicId)}${target.projectionVersion}:${target.dayPosition}:${target.stagePosition}`

// Keep only public coordinates so removal remains available while the TT is closed.
export const rememberLivePushRegistration = (publicId: string, target: LivePushStage) =>
  setLivePushStorage(registrationKey(publicId, target), '1')

export const forgetLivePushRegistration = (publicId: string, target: LivePushStage) => {
  try { localStorage.removeItem(registrationKey(publicId, target)) } catch { /* Storage is unavailable. */ }
}

export const readLivePushRegistrations = (publicId: string): LivePushStage[] => {
  const prefix = registrationPrefix(publicId)
  try {
    const targets: LivePushStage[] = []
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (!key?.startsWith(prefix)) continue
      const [projectionVersion, day, stage] = key.slice(prefix.length).split(':')
      const dayPosition = Number(day)
      const stagePosition = Number(stage)
      if (isLivePushProjectionVersion(projectionVersion) && isLivePushPosition(dayPosition) &&
        isLivePushPosition(stagePosition)) targets.push({ projectionVersion, dayPosition, stagePosition })
    }
    return targets
  } catch {
    return []
  }
}

const getOrCreateToken = () => {
  const existing = readLivePushToken()
  if (existing) return existing
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  return setLivePushStorage(tokenKey, token) ? token : undefined
}

export const getLivePushToken = () => navigator.locks
  ? navigator.locks.request(tokenKey, getOrCreateToken)
  : Promise.resolve(getOrCreateToken())

export const getLivePushApplicationKey = (value: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), character => character.charCodeAt(0))

export const registerLivePushWorker = () =>
  navigator.serviceWorker.register('/live-push-worker.js', { updateViaCache: 'none' })

export interface PilotReply {
  code?: string
  vapidPublicKey?: string
  registered?: boolean
  subscriptionCurrent?: boolean
  deviceId?: string
}

export const requestLivePush = async (
  config: EnabledCloudConfig,
  payload: object,
  signal = AbortSignal.timeout(8000),
): Promise<PilotReply> => {
  const url = new URL('/functions/v1/live-web-push-pilot', config.supabaseUrl)
  const result = await fetch(url, {
    method: 'POST',
    headers: { apikey: config.supabasePublishableKey, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store',
    signal,
  })
  try {
    const body: unknown = await result.json()
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body
  } catch {
    // A missing or protected Function can return a non-JSON response.
  }
  return { code: 'unavailable' }
}
