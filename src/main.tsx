import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { resolveAppStartupMode } from './appStartup.ts'
import { cloudConfig } from './cloud/cloudConfig.ts'
import { isTimetablePreShareHash } from './share/timetablePreShareRouting.ts'
import {
  createLocalAppReturnUrl,
  resolveLiveTimetableHash,
  resolvePublicLiveTimetableRoute,
} from './live/liveTimetableRouting.ts'
import { isLivePushHome } from './live/liveWebPushRoute.ts'
import './index.css'

const root = createRoot(document.getElementById('root')!)
const livePushHome = isLivePushHome(window.location.search)
const startupMode = resolveAppStartupMode({
  isPublicLive: resolvePublicLiveTimetableRoute(
    window.location.search, window.location.hash,
  ) !== undefined,
  isShare: isTimetablePreShareHash(window.location.hash),
  cloudStatus: cloudConfig.status,
})
const requestedLiveRoute = resolveLiveTimetableHash(window.location.hash)

if (livePushHome || startupMode === 'public-live') {
  const manifest = document.createElement('link')
  manifest.rel = 'manifest'
  manifest.href = '/live-push.webmanifest'
  document.head.append(manifest)
  const appleIcon = document.createElement('link')
  appleIcon.rel = 'apple-touch-icon'
  appleIcon.href = '/live-push-192.png'
  document.head.append(appleIcon)
}

const renderAppStartupError = () => {
  root.render(
    <main role="alert">
      <h1>アプリを起動できませんでした</h1>
      <p>設定または通信状態を確認して、ページを再読み込みしてください。</p>
    </main>,
  )
}

if (livePushHome) {
  void import('./components/LivePushHome.tsx').then(({ LivePushHome }) => {
    root.render(<StrictMode><LivePushHome /></StrictMode>)
  }).catch(renderAppStartupError)
} else if (startupMode === 'public-live') {
  void import('./components/PublicLiveTimetablePage.tsx').then(({ PublicLiveTimetablePage }) => {
    root.render(
      <StrictMode>
        <PublicLiveTimetablePage config={cloudConfig} />
      </StrictMode>,
    )
  }).catch(renderAppStartupError)
} else if (startupMode === 'local' && requestedLiveRoute) {
  root.render(
    <main role="alert">
      <h1>Live TTはCloudモード専用です</h1>
      <p>Cloud設定を有効にして、認証済みのWorkspaceから開いてください。</p>
      <a href={createLocalAppReturnUrl(
        window.location.pathname,
        window.location.search,
      )}>イベント画面へ戻る</a>
    </main>,
  )
} else if (startupMode === 'local') {
  void import('./App.tsx').then((app) => {
    const App = app.default
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    )
  }).catch(renderAppStartupError)
} else if (startupMode === 'cloud-invalid') {
  root.render(
    <main role="alert">
      <h1>クラウド設定エラー</h1>
      <p>{cloudConfig.status === 'invalid' ? cloudConfig.message : 'クラウド設定を確認してください。'}</p>
    </main>,
  )
} else if (startupMode === 'cloud-enabled') {
  void Promise.all([
    import('./cloud/CloudRouteApp.tsx'),
    import('./cloud/CloudAppGate.tsx'),
  ]).then(([route, cloud]) => {
    root.render(
      <StrictMode>
        <cloud.CloudAppGate config={cloudConfig}>
          <route.CloudRouteApp />
        </cloud.CloudAppGate>
      </StrictMode>,
    )
  }).catch(renderAppStartupError)
} else {
  void Promise.all([
    import('./share/timetablePreShareCodec.ts'),
    import('./components/TimetablePreSharePage.tsx'),
    import('./components/TimetablePreShareErrorPage.tsx'),
  ]).then(([routing, sharePage, errorPage]) => {
    const route = routing.resolveTimetablePreShareRoute(
      window.location.hash,
      window.location.href.length,
    )
    root.render(
      <StrictMode>
        {route.kind === 'share'
          ? <sharePage.TimetablePreSharePage snapshot={route.snapshot} />
          : <errorPage.TimetablePreShareErrorPage />}
      </StrictMode>,
    )
  }).catch(() => {
    root.render(
      <main role="alert">
        <h1>共有リンクを開けませんでした</h1>
        <p>このリンクが壊れているか、対応していない形式の可能性があります。</p>
      </main>,
    )
  })
}
