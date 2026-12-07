import { useEffect, useRef, useState } from 'react'
import type { EnabledCloudConfig } from '../cloud/supabaseClient.ts'
import { createPublicLiveTimetableUrl } from '../live/liveTimetableRouting.ts'
import {
  changeLivePushRegistration, getLivePushApplicationKey, getLivePushToken, readLivePushRegistrations,
  readLivePushRegistrationStatus, readLivePushToken, registerLivePushWorker, rememberLiveLink, requestLivePush,
} from '../live/liveWebPushClient.ts'
import type { LivePushStage } from '../live/liveWebPushRoute.ts'

interface PilotState {
  key: string
  registration?: ServiceWorkerRegistration
  subscription?: PushSubscription | null
  registered?: boolean
  subscriptionCurrent?: boolean
  deviceId?: string
  error?: string
}

const errorMessages: Record<string, string> = {
  capacity: 'この試験Eventの登録上限に達しています。',
  enrollment_denied: '試験コードを確認してください。',
  target_changed: '公開対象が変更されました。時刻表を更新してください。',
  subscription_unavailable: 'このブラウザーの通知購読を確認できません。試験担当者に確認してください。',
}

export function LivePushRegistration({ config, publicId, projectionVersion, dayPosition, stagePosition }:
  { config: EnabledCloudConfig; publicId: string } & LivePushStage) {
  const [pilot, setPilot] = useState<PilotState>()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const operation = useRef({ sequence: 0, changing: false })

  useEffect(() => {
    let active = true
    const input = { publicId, projectionVersion, dayPosition, stagePosition }
    const refresh = async () => {
      if (operation.current.changing) return
      const sequence = ++operation.current.sequence
      const isCurrent = () => active && operation.current.sequence === sequence
      let verifiedKey: string | undefined
      try {
        const { vapidPublicKey: key } = await requestLivePush(config, { action: 'config', publicId })
        if (!isCurrent() || !key || !/^B[A-Za-z0-9_-]{86}$/u.test(key)) return
        verifiedKey = key
        if (!window.isSecureContext || !navigator.locks || !('serviceWorker' in navigator) || !('Notification' in window) ||
          !('PushManager' in window)) {
          setPilot({ key, error: 'この環境では通知を登録できません。iPhoneではホーム画面に追加したWebアプリから開いてください。' })
          return
        }
        const registration = await registerLivePushWorker()
        const ready = registration.active ? registration : await navigator.serviceWorker.ready
        if (new URL(ready.active?.scriptURL ?? '/', location.origin).pathname !== '/live-push-worker.js') {
          throw new Error('Unexpected Live Push service worker')
        }
        const subscription = await ready.pushManager.getSubscription()
        const token = readLivePushToken()
        const status = token
          ? await readLivePushRegistrationStatus(config, { ...input, token }, subscription?.endpoint)
          : {}
        if (isCurrent()) setPilot({ key, registration: ready, subscription,
          ...(status.code
            ? { error: errorMessages[status.code] ?? '登録状態を確認できません。時間をおいて開き直してください。' }
            : { registered: status.registered, subscriptionCurrent: status.subscriptionCurrent, deviceId: status.deviceId }),
        })
      } catch {
        if (isCurrent()) setPilot(previous => {
          const key = verifiedKey ?? previous?.key
          return key ? { ...previous, key, error: '通知を準備できません。時間をおいて開き直してください。' } : undefined
        })
      }
    }
    const onFocus = () => { void refresh() }
    onFocus()
    window.addEventListener('focus', onFocus)
    return () => {
      active = false
      window.removeEventListener('focus', onFocus)
    }
  }, [config, publicId, projectionVersion, dayPosition, stagePosition])

  if (!pilot) return null
  const changeRegistration = async (action: 'register' | 'unregister') => {
    if (operation.current.changing) return
    ++operation.current.sequence
    operation.current.changing = true
    setBusy(true)
    setMessage('')
    try {
      let subscription = pilot.subscription
      if (action === 'register' && pilot.registration) {
        const applicationServerKey = getLivePushApplicationKey(pilot.key)
        const subscribedKey = subscription?.options.applicationServerKey
        if (subscribedKey && (subscribedKey.byteLength !== applicationServerKey.length ||
          new Uint8Array(subscribedKey).some((byte, index) => byte !== applicationServerKey[index]))) {
          setMessage('この端末の試験用の通知設定が変わりました。試験担当者に確認してください。')
          return
        }
        // subscribe() must start directly in the user's click on iOS.
        subscription ??= await pilot.registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey,
        })
        setPilot(previous => previous && ({ ...previous, subscription }))
      }
      const token = action === 'register' ? await getLivePushToken() : readLivePushToken()
      if (!token) throw new Error('No persistent device token')
      const target = { publicId, projectionVersion, dayPosition, stagePosition, token }
      const result = await changeLivePushRegistration(config, action === 'register'
        ? { ...target, action, enrollmentCode: code.trim(), subscription: subscription?.toJSON() }
        : { ...target, action })
      if (result.code || result.registered !== (action === 'register')) {
        setMessage(errorMessages[result.code ?? ''] ?? '通知の設定を変更できませんでした。')
        return
      }
      setPilot(previous => previous && ({ ...previous, registered: result.registered,
        subscriptionCurrent: result.subscriptionCurrent, deviceId: result.deviceId }))
      if (result.registered) {
        const link = createPublicLiveTimetableUrl(location.origin, publicId)
        if (link) rememberLiveLink(link)
      }
      setCode('')
      setMessage(result.registered ? 'このStageの通知を登録しました。' : 'このStageの通知を解除しました。')
    } catch {
      setMessage(window.Notification?.permission === 'denied'
        ? '通知が許可されていません。端末またはブラウザーの設定を確認してください。'
        : '通知の設定を変更できませんでした。')
    } finally {
      operation.current.changing = false
      setBusy(false)
    }
  }

  return (
    <section className="public-live-panel" aria-label="Stageの試験通知">
      {pilot.error && <p role="status">{pilot.error}</p>}
      {pilot.registration && !pilot.error && !pilot.subscriptionCurrent && (
        <>
          <p>試験通知は端末の通知欄やロック画面にも表示されます。</p>
          {pilot.registered && <p>端末の通知設定が変わったか、登録の期限が切れました。必要なら再登録してください。</p>}
          <form className="public-live-push-form" onSubmit={event => {
            event.preventDefault()
            void changeRegistration('register')
          }}>
            <label htmlFor="live-push-code">試験コード</label>
            <input id="live-push-code" type="password" value={code}
              onChange={event => setCode(event.currentTarget.value)} required maxLength={64} autoComplete="off" />
            <button type="submit" disabled={busy || !code}>このStageの通知を受け取る</button>
          </form>
        </>
      )}
      {pilot.registered && (
        <>
          {pilot.deviceId && <p>試験端末ID <code>{pilot.deviceId}</code></p>}
          <button type="button" disabled={busy} onClick={() => void changeRegistration('unregister')}>
            このStageの通知を解除
          </button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  )
}

export function ClosedLivePushRegistrations({ config, publicId }:
  { config: EnabledCloudConfig; publicId: string }) {
  const [targets, setTargets] = useState(() => readLivePushRegistrations(publicId))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const remove = async (target: LivePushStage) => {
    const token = readLivePushToken()
    if (!token || busy) return
    setBusy(true)
    setMessage('')
    try {
      const result = await changeLivePushRegistration(config, { action: 'unregister', publicId, token, ...target })
      if (result.code || result.registered !== false) throw new Error('Removal unsuccessful')
      setTargets(readLivePushRegistrations(publicId))
      setMessage('このStageの通知を解除しました。')
    } catch {
      setMessage('通知を解除できませんでした。通信状態を確認してやり直してください。')
    } finally {
      setBusy(false)
    }
  }
  if (!targets.length && !message) return null
  return (
    <section className="public-live-panel" aria-label="試験通知の解除">
      {targets.length > 0 && (
        <>
          <p>この端末で登録した試験通知</p>
          <ul>
            {targets.map(target => (
              <li key={`${target.projectionVersion}-${target.dayPosition}-${target.stagePosition}`}>
                <button type="button" disabled={busy} onClick={() => void remove(target)}>
                  開催日 {target.dayPosition + 1}・Stage {target.stagePosition + 1}
                  （投影版 {target.projectionVersion}）の通知を解除
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  )
}
