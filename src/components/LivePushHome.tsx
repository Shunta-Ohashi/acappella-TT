import { useEffect, useState } from 'react'
import { readLastLiveLink, registerLivePushWorker, rememberLiveLink } from '../live/liveWebPushClient.ts'
import { readLiveHomeLink } from '../live/liveWebPushRoute.ts'
import './PublicLiveTimetablePage.css'

export function LivePushHome() {
  const [link, setLink] = useState('')
  const [invalid, setInvalid] = useState(false)
  const origin = window.location.origin
  const recent = readLiveHomeLink(origin, readLastLiveLink() ?? '')
  useEffect(() => {
    if (window.isSecureContext && 'serviceWorker' in navigator) {
      void registerLivePushWorker().catch(() => {})
    }
  }, [])

  return (
    <main className="public-live">
      <section className="public-live-panel">
        <h1>公開Live TT</h1>
        {recent && <p><a href={recent}>前回のLive TTを開く</a></p>}
        <form className="public-live-push-form" onSubmit={event => {
          event.preventDefault()
          const target = readLiveHomeLink(origin, link)
          if (target) {
            rememberLiveLink(target)
            window.location.assign(target)
          } else setInvalid(true)
        }}>
          <label htmlFor="live-push-link">公開Liveの共有リンク</label>
          <input id="live-push-link" value={link} onChange={event => {
            setLink(event.currentTarget.value)
            setInvalid(false)
          }} inputMode="url" autoComplete="off" required />
          <button type="submit">開く</button>
          {invalid && <p role="alert">このサイトの公開Live共有リンクを入力してください。</p>}
        </form>
      </section>
    </main>
  )
}
