# 公開 Live の Web Push 設計案

追加費用をかけず、専用 Supabase Project
`sqrbioyjhxoehbmacujf` と専用 Vercel の Preview で、合成 Event を使って少数端末から検証する。
本番導入は保留。進行のお知らせは PR #81 で統合済み。試験実装と実機の結果は
[引き継ぎ](handoff.md#web-pushの試験実装) に記録する。

## 現行の契約と共通化の範囲

- 公開画面は `/?view=live#<publicId>` で起動し、ログインなしで
  `load_live_timetable_public` から実効公開中の Public DTO を取得する。DTO は開催日・Stage・演目の
  position、文字列の `projectionVersion`、公開名、種別と実開始・実終了時刻を持つ。
  Stage の内部 ID は公開しない。
  [公開 Live の画面と取得契約](live-tt-state-foundation.md#公開リンクの閲覧画面)
- 画面内の「進行のお知らせ」は、最新 DTO から選択中の開催日・Stage の進行実績を組み立てる。
  30秒更新、手動更新、タブ・回線復帰、45秒での非表示は公開画面の契約をそのまま使う。
  Web Push の購読・配達状態は持たない。
- Web Push は確定した演奏の開始・終了を、登録済み端末へ送る。後続 PR で文言とイベントの
  タイムゾーンによる整形を比較し、UI に依存しない部分だけ共通化する。送信の起点、
  購読先、待ち行列、再試行、有効期限はサーバー側で管理する。画面のポーリングと再描画は
  送信に使わない。休憩のお知らせは画面内で表示し、Push 初版は演奏に限る。
  出演者同士の会話は既存 LINE グループを使う。

## 推奨構成

| 選択肢 | 採用判断 |
| --- | --- |
| 専用 Vercel Preview に公開画面・Web App Manifest・Service Worker、専用 Supabase に購読 API・送信待ち・送信 Edge Function・Cron | 推奨。進行と同じ DB トランザクションで送信予定を記録でき、送信をコミット後の別処理にできる。サブ分の起動間隔を専用 Project で試せる。 |
| 送信だけ Vercel の Node.js Function、起動と送信待ちは Supabase | Edge Runtime で選んだ Web Push ライブラリの暗号化・外向き HTTPS が成立しない場合の代案。専用 Preview へのサーバー間認証と到達性、Vercel Functions の使用量が増える。Vercel Hobby の Cron は最低日次のため、この試験の起動には使わない。 |

送信はブラウザー標準の Web Push と VAPID を使う。初版の送信先は iPhone のホーム画面
Web アプリと Android Chrome。Apple Developer Program への登録は不要。試験の前に、選定した
ライブラリで Apple／Chrome の実購読に対する暗号化、署名、タイムアウト付き HTTPS を確認する。
[WebKit の iOS／iPadOS Web Push](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) ·
[VAPID RFC 8292](https://www.rfc-editor.org/rfc/rfc8292) ·
[暗号化 RFC 8291](https://www.rfc-editor.org/rfc/rfc8291) ·
[Vercel Cron の制限](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)

### 画面と Service Worker

- 公開 Event に有効な Stage を選んだ状態で「この Stage の通知を受け取る」「解除」を表示する。
  HTTPS、Service Worker、Push API、通知権限の対応を確認する。iOS 16.4 以降はホーム画面に
  追加した Web アプリから、Android Chrome は対応ブラウザーから、本人のボタン操作でのみ権限を求める。
  端末に既存の `PushSubscription` があれば再利用し、Event／Stage の設定を個別管理する。
  権限拒否・非対応・登録エラー時も公開 TT は閲覧できる。許可前に、公開バンド名と実時刻が
  ロック画面などに表示され得ることを示す。
  [W3C Push API](https://www.w3.org/TR/push-api/) ·
  [Chrome の購読手順](https://web.dev/articles/push-notifications-subscribing-a-user) ·
  [WebKit のホーム画面アプリ](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
- 固定 origin に `display: standalone` と固定の `id` を持つ manifest を置く。
  `start_url` 候補は同じ origin の `/?view=live-home`。この入口に同一 origin の共有リンクを
  入力して対象を開けるようにし、端末内に保存した直近の公開リンクがあれば再利用する。
  購読プロンプトは公開 Live ページで行う。インストール元ブラウザーとホーム画面アプリ間での
  状態引継ぎを前提にせず、インストール後に合成 Event の公開リンクを開いてから登録する。
  公開 ID は manifest や `start_url` に固定しない。Service Worker は対象 origin に登録し、
  `push` と `notificationclick` を扱う。`userVisibleOnly: true` で購読し、受けた Push は
  表示可能な通知にする。Live データのオフラインキャッシュは追加しない。
  [WebKit の表示要件](https://webkit.org/blog/12945/meet-web-push/#power-and-privacy)
- 通知ペイロードは種別・メッセージ・表示用実時刻・クリック先・期限・重複抑止用の通知 ID に絞る。
  `showNotification()` に通知 ID を `tag` として渡し、同一通知の再表示を抑える。
  送信時の `Topic` も同じ通知の再試行で固定し、サービスで待機中の重複を抑える。
  タップ先は `/?view=live&day=<dayPosition>&stage=<stagePosition>&projectionVersion=<projectionVersion>#<publicId>`。
  `projectionVersion` には通知作成時の投影版を文字列で保持し、送信や再試行時に置き換えない。
  Service Worker で同一 origin と公開 Live への遷移先であることを検証し、既存の対象ウィンドウへ遷移するか
  新しく開く。タップ後は最新の Public DTO を取得し、投影版が文字列として一致し、指定された
  開催日と Stage の組が存在する場合だけ位置指定を適用する。位置指定がある URL で投影版が欠落、
  不正、不一致の場合や、指定した組が存在しない場合は「通知の対象が変更されました」と示し、
  開催日と Stage を選び直せる状態にする。利用者が選ぶまで別 Stage は自動選択しない。
  公開停止中は既存の未公開表示に従う。位置指定のない従来の共有 URL は従来どおり解釈する。

### 購読と宛先の保護

- 後続 migration で非公開スキーマに、端末購読、Event／Stage ごとの登録、進行通知の送信待ち
  （outbox）、宛先別の試行状態を設ける。購読管理の Edge Function は公開 ID と開催日／Stage
  position と閲覧時の投影版を検証し、実効公開中の対象を DB 上で特定する。同じ位置で投影が
  差し替わった場合は登録を拒否する。購読は解決した内部 Stage と投影版に結び付ける。
  投影の差替え時は別 Stage として扱い、再登録を求める。
- OAuth や既存の運営者セッションを公開閲覧・端末登録の前提にしない。初回にインストール単位の
  推測困難な管理トークンを作り、サーバーはハッシュを保持する。同じトークンで再試行可能な登録・
  解除にし、他の端末の購読は参照・更新させない。購読の更新で既存の宛先を上書きする場合も管理権限を
  確認する。Stage の解除は公開状態とは独立に受け付け、対象 Stage のサーバー側登録だけを無効にする。
  有効な登録が0件になっても、解除処理では共有する端末購読を削除せず、ブラウザーの
  `unsubscribe()` も呼ばない。
  試験クライアントは登録を送る前に解除用の公開座標を保存する。保存できなければ登録を送らず、
  通信切断などで結果が不明なら座標を保持する。登録が明示的に拒否された場合は今回だけ追加した座標を消す。
  同じ公開 ID・投影版・開催日・Stage の操作と座標の更新は Web Locks でタブ間の順序をそろえる。
  登録状態の再確認で旧版の保存漏れが見つかった場合も、同じロックの中で座標を補う。
  端末保存領域の消去、権限取消や購読失効に備えて、有効期間切れを掃除し、再訪時には
  `getSubscription()` と登録状態を照合する。
- アプリの管理トークンは端末内の管理用途に限り保持する。endpoint／`p256dh`／`auth` は
  端末ネイティブ API から購読時に HTTPS で送信し、サーバーの必要な処理だけに渡す。
  購読先を返す API や直接の Data API 権限は設けず、Public DTO・配布物・ログ・Git・
  アプリ独自の端末ストレージに含めない。VAPID 秘密鍵は送信側のシークレットに保持し、
  配布するのは公開鍵だけ。試験と将来の本番の鍵・購読を分ける。
- 登録 API は固定 Preview origin の CORS、入力サイズ・頻度・Stage 当たりの登録数の上限を
  設け、試験中は合成 Event と少数端末に制限する。CORS とは別に管理トークンで更新・解除を検証する。
  登録時と送信時に正規のブラウザー push サービスの HTTPS endpoint を確認し、
  許可ホスト外・非標準ポート・URL 認証情報・転送を拒否する。許可ホストは対象ブラウザーの
  公式情報と実機で確定し、端末 URL をログへ出さない。閲覧者に任意の送信を行う API は公開しない。
  [Supabase の Edge Function 認証](https://supabase.com/docs/guides/functions/auth) ·
  [API キーの公開範囲](https://supabase.com/docs/guides/getting-started/api-keys) ·
  [WebKit の送信先](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

### DB 確定から送信まで

1. 現行 `transition_live_timetable_entry` は認可・CAS・ロックを経て、`clock_timestamp()` を
   Entry に保存し、Stage revision とともにコミットする。次の migration で、実開始または実終了が
   初めて保存され、かつその時点で実効公開中の Performance にだけ、同じトランザクション内で
   outbox へ一意キー付きで1件記録する。キーは Live／投影版／Entry／開始・終了の種別。
   同じ処理に外部通信を含めない。開始・終了の各 RPC の入出力、既存のロック順と CAS を保持する。
   [既存の状態遷移](../supabase/migrations/20261021050414_live_timetable_operator_ui.sql#L525)
2. 時間を限定した Supabase Cron を30秒間隔の候補とし、期限内の処理対象があるときにだけ
   `pg_net` で専用 Edge Function を呼ぶ。処理対象がなければ DB 内の確認で終了し、
   Cron の実行履歴は増えるが、Function 呼出しや Push 送信は発生しない。通常時の初回送信は
   次の起動までの約0〜30秒にキュー待ち・通信時間が加わる想定。端末への到達時間は実機で測る。
   Cron の呼出しには Vault から取得した
   サーバー間の認証情報を使う。Edge Function はコミット済み outbox に対して、
   確定時点に登録済みの端末を展開し、現在も有効な登録を対象にする。配送の一意キーは
   outbox ID と端末 ID の組。送信試行の確保は宛先ごとの短い DB トランザクションで直列化し、
   送信を待つ間は進行レコードのロックを保持しない。
   [Supabase Cron の秒間隔](https://supabase.com/docs/guides/cron/quickstart) ·
   [Edge Function のスケジュールと Vault](https://supabase.com/docs/guides/functions/schedule-functions)
3. 初期案は確定実時刻から3分を送信期限とし、HTTP の push TTL には各試行時点の残り秒数を渡す。
   送信期限は再試行で延長しない。外部送信前の DB トランザクションで、元の期限内かつ消費済み試行が
   3回未満であることを確認し、1試行を消費してコミットした後に送信する。確保した1試行につき外部送信は
   1回までとし、送信の前後で worker が停止しても消費済み試行を戻さない。期限切れリースを回収するときも、
   残り試行数と元の送信期限を確認したうえで、新しい試行を確保する。一時的なネットワーク障害・5xx・429 や
   リース切れで送信結果が不明な場合はこの範囲で再試行でき、429 では
   `Retry-After` が元の期限内に収まる場合に限って再試行する。失効が確認できる 404／410 は購読を
   無効化し、その他の恒久エラーは停止して理由を集計する。成功は push サービスの受付を意味する。
   合計3試行は1通知・1端末あたりの上限。受付済みか不明なまま同じ ID で再試行すると、二重表示の可能性が
   残る。試行数の上限と端末への配達や重複表示の防止は別に扱う。バンド・時刻は公開可能な確定値から
   構成し、既読・受信確認は追加しない。
   保留・失効データは最小限の運用期間で掃除し、ログには状態と件数だけを残す。
   [Web Push プロトコルと TTL](https://www.rfc-editor.org/rfc/rfc8030)
4. 既存の公開切替のロック順を保ち、実効公開が変わるたびに Web Push 用の公開世代を進める。
   outbox に世代を記録し、送信直前に公開中・世代一致・Stage 登録と購読の有効性・期限内を再照合する。
   停止から再公開をまたぐ待ちと、非公開中に保存された実績は送らない。同じ投影版の有効な登録
   は再公開後の新しい進行から再開する。送信直前の照合と外部受付の間には競合窓が残るため、
   公開停止・Stage 解除のいずれも、送信中・受付済み・表示済みの通知を完全には取り消せない。
   端末通知の TTL は push サービスが未配信通知を保持する期限で、OS で表示済みの通知の消去時刻や、
   公開画面の45秒期限とは独立する。
   タップ時は現在の公開状態を既存 API から取得する。
   [公開切替の現行契約](live-tt-state-foundation.md#ownerによる閲覧公開管理)

## 無料枠と試験で測るもの

- **Supabase Free** の公表枠は DB 500 MB、未キャッシュ egress 5 GB、Edge Functions 50万
  invocation。Free Project は1週間非稼働で休止し得る。送信側の CPU・メモリ・実行時間と、
  DB の outbox・購読・Cron 実行履歴の増分を監視する。対象 Project の Postgres／拡張の
  対応版・利用率、残容量、休止状況は試験前に確認する。
  [Supabase Pricing](https://supabase.com/pricing) ·
  [Edge Functions 制限](https://supabase.com/docs/guides/functions/limits)
- **Vercel Hobby** の公表枠では Fast Data Transfer 100 GB、Fast Origin Transfer 10 GB、
  CDN Requests 100万。Preview の配備・配信と既存の閲覧分を含めた実測値、匿名端末からの
  固定ホスト到達性、利用条件を確認する。Node.js の代案を選ぶ場合は Functions の
  100万 invocation／4 CPU 時間／360 GB 時間も確認する。
  [Vercel Hobby](https://vercel.com/docs/plans/hobby) ·
  [Deployment Protection](https://vercel.com/docs/deployment-protection)
- 40人が各1端末で同じ Stage を登録し、演奏20件の開始・終了を通知する例は、最大
  `40 × 20 × 2 = 1,600` 通の初回送信。再試行と複数端末はこれに加算される。
  30秒おきの Cron は起動時間1時間当たり120回で、空振りを Function 呼出しと分けて測る。
  40人が公開画面を開き続けると、30秒更新で1時間約4,800回の公開 read が別途発生し、
  実測 DTO サイズと閲覧時間が egress に効く。初回は本人を含む少数端末に限定し、
  成功・失敗・再試行、Push サービス応答、確定から端末表示までの時間、使用量を記録する。

## 実装順と最初の実機到達点

1. 「進行のお知らせ」のレビューと統合はその Feature の範囲で行う。Web Push の実装は
   開始時点の最新 main から別ブランチで行う。お知らせが統合済みなら共通化候補を確認し、
   未統合でも既存の公開 Live 契約を基に試験部分を進める。
2. **PR 1 の候補 `feature/live-web-push-pilot`**。manifest、Service Worker、Stage 指定の
   公開 URL、購読 API、購読・試行状態、テスト専用送信を用意する。最初の送信は、認可済みの本人が
   合成 Event に登録済みの自分の試験端末だけをサーバー側で指定する。本文は
   「アカペラTTのテスト通知です」に固定し、購読者一般からの送信は受け付けない。
   進行 RPC との連動は PR 2 に置く。専用 Vercel `acappella-tt-live-test` で、
   [試験ブランチの初回Preview準備](#試験ブランチの初回preview準備)を行う。新ブランチに生成された
   固定 `vercel.app` URL を検証してから登録先にし、配備ごとの
   固有 URL は使わない。試験の入口は
   `https://<Vercelで確認した固定ブランチホスト>/?view=live-home`、
   最初の実機試験の通知リンクは同じ origin の
   `/?view=live&day=<dayPosition>&stage=<stagePosition>&projectionVersion=<projectionVersion>#<合成EventのpublicId>`。
   投影版はテスト通知作成時の文字列を使う。ホスト名は未発行。端末の登録前に
   [匿名端末からの到達確認](#匿名端末からの到達確認)を行う。
   既存の `feature/live-tt-operator-ui`、対応する固定 Preview、Production は保持する。
   [Vercel の固定ブランチ URL](https://vercel.com/docs/deployments/generated-urls)
3. **最初の実機到達点は本人の Android Chrome 1台**。iPhone のホーム画面 Web アプリにも対応し、
   iPhone 実機検証は後日、利用を案内する前に同じ手順を1台以上で行う。
   合成 Event の Stage を任意登録し、通常閲覧もできることを確認する。
   アプリやタブを前面から外してテスト通知を受け、タップで同じ固定ホストの対象 Stage が開き、
   新規の公開 read から最新 TT が表示されることを確認する。各端末で解除し、サーバーで宛先が
   対象外になり、同じ経路から別 ID のテスト通知を発行しても配送候補0件となることを確認する。
   端末・OS／ブラウザー・ホスト・対象版・登録／受信／遷移／解除を記録する。権限拒否と非対応時は
   通常閲覧を確認する。
   - 全枠未開始の合成 Event で旧投影版のテスト通知を送り、Live 進行 OFF → 投影差し替え →
     進行 ON・明示再公開の後に古い通知をタップする。同じ位置に別 Stage があっても選び直しを求める
     ことを確認する。位置指定のない共有 URL では従来の表示を確認する。
   - 同じ共有購読を使うタブ1で Stage A の解除応答を遅らせ、その間にタブ2で Stage B を登録する。
     A の解除応答が届いた後、B の通知が同じ端末に届くことを確認する。
   - 同じ Stage では、タブ1の解除応答までタブ2の登録要求が待機し、再登録後に解除情報が残る。
     公開中と公開停止中の解除を対象にする。登録がサーバーで成立した後に応答が失われても、公開停止後に解除できることを確認する。
4. **PR 2 の候補 `feature/live-web-push-transitions`**。PR 1 統合後の main を基点に開始・終了の
   outbox と公開世代、Cron、再試行、期限と掃除を追加する。合成 Event で公開中の開始・終了各1件、
   Stage 外の配送0件、CAS 拒否で0件、並行 worker、障害後再試行、停止と再公開、権限・解除と
   競合する場合を確認する。送信前、送信後かつ結果保存前に worker を止める試験と、複数 worker が
   同じ期限切れリースを並行回収する試験を行い、消費済み試行が戻らず、3試行または元の期限に達すると
   外部送信が止まることを確認する。PR 1 の検証用ブランチを保持し、合意後に新候補へ更新して
   試験 origin を継続する。送信先や端末が変わる場合は記録し直す。

### ローカル試験実装と送信方法

- `/?view=live-home` がホーム画面アプリの入口。固定ホストの合成 Event の通常共有リンクを開いて、
  Stageを選択する。通知の登録には試験コードを入力する。公開画面とService WorkerはLiveデータを
  キャッシュしない。端末に保持する登録情報は管理トークンと公開座標に限り、公開終了時の解除にも
  使う。Stage解除でブラウザーの共有購読は停止しない。
- 専用ProjectのEdge Function名は `live-web-push-pilot`。試験環境へ反映する段階で、この関数だけ、
  匿名登録を扱えるよう `verify_jwt=false` で配備する。登録は合成Eventの公開ID・固定origin・
  試験コードに限定する。固定originはCORSの制御にも使う。送信は有効なSupabaseユーザーJWT、
  試験担当者のUUID、対象WorkspaceのOwner権限をすべて確認する。
- Edge側の環境変数は `LIVE_PUSH_PILOT_ORIGIN`、`LIVE_PUSH_PILOT_PUBLIC_ID`、
  `LIVE_PUSH_PILOT_OPERATOR_ID`、`LIVE_PUSH_PILOT_ENROLLMENT_CODE`、
  `LIVE_PUSH_VAPID_PUBLIC_KEY`、`LIVE_PUSH_VAPID_PRIVATE_KEY`、`LIVE_PUSH_VAPID_SUBJECT`。
  試験コードは32バイトの乱数を16進小文字にした64桁。VAPIDに試験専用の固定鍵を使い、秘密鍵・
  試験コード・運営JWT・宛先URLをログやGitに残さない。初期のHTTPS送信先はChromeのFCMとAppleの
  Pushサービスに制限し、実端末で得た宛先の互換性を試験時に確認する。
- 試験コードによる新規端末登録は同じ試験Eventの現行投影で最大4台。端末登録の有効期間は7日。
  ブラウザー側の保存データを消去して管理トークンを失った場合、既存の購読を新しいトークンで
  上書きできない。試験設定を更新する場合は専用Previewと端末の購読を照合し、必要に応じて
  ブラウザーのサイト設定から準備し直す。
- 送信したい端末1台の `試験端末ID` を登録済みの画面で確認する。送信コマンドには
  `LIVE_PUSH_SUPABASE_URL`、`LIVE_PUSH_SUPABASE_PUBLISHABLE_KEY`、
  `LIVE_PUSH_OPERATOR_ACCESS_TOKEN` を実行環境だけに渡す。

  ```text
  node scripts/sendLiveWebPushPilot.mjs --public-id <公開ID> --device-id <試験端末ID> --projection-version <投影版> --day <開催日position> --stage <Stage position>
  ```

  初回送信は固定文面1通。試行結果が不明または `retry` のときは、当初の `notificationId` を
  `--notification-id` に指定して再試行する。`accepted` はpushサービスの受付で、端末表示は実機で確認する。
  試験送信でも3分・3回の制約を使う。公開の切替・投影・端末購読・Stage再登録で途中の試行を引き継がない。
  Pilotでは公開管理revisionを照合するため、担当変更などで管理revisionが進んだ場合も古い試行を停止する。
  配送確保の応答後と暗号化準備が終わった送信直前に時間を確認する。通知期限まで1秒未満なら停止し、
  試行の確保期限まで8秒以下なら送信せず `waiting` を返す。消費済み試行はDBに残し、元の期限を延長しない。
  送信時にpushサービスへ渡すTTLは、送信直前の残り秒数を切り捨てた値にする。
  定期実行、進行用outbox、試験データの定期掃除は後続。Hosted試験の終了時に対象を識別して試験データを掃除する。
- ローカルでは `node --test tests/liveWebPushPilot.test.mjs tests/publicLiveTimetable.test.mjs`、
  Denoの型検査、全migrationを適用した使い捨てDBで `supabase/tests/live_web_push_pilot.sql` を使う。
  SQL試験は合成データを使うため、専用Hostedや既存のローカルDBで実行しない。

### 試験ブランチの初回Preview準備

共通Preview設定の継承や固定URLだけでは接続先を判断しない。進行のお知らせの初回配備では、
共通PreviewのURLが本番Supabaseを指し、GitHubに未作成のブランチへの変数設定は拒否された。
[進行のお知らせの準備記録](handoff.md#2026-12-03-jstの進行のお知らせと後続web-push)

1. 初回push前に `vercel.json` の `git.deploymentEnabled` で試験ブランチ名だけを `false` にする。
   `tests/deploymentConfig.test.mjs` の厳密比較も一時設定に合わせ、両ファイルを一時コミットにする。
   そのコミットを先端として初回pushし、対象ブランチの自動配備が停止されていることを確認する。
2. 専用 Vercel Project で対象ブランチかつPreview専用に `VITE_SUPABASE_URL` を
   `https://sqrbioyjhxoehbmacujf.supabase.co`、`VITE_SUPABASE_PUBLISHABLE_KEY` を同じ専用Projectの
   publishable key、`VITE_CLOUD_REQUIRED` を `true` に設定する。再取得でブランチ・環境と3件の
   実値を照合する。キー本文はログやGitに残さない。
3. 照合後、一時停止とテストの一時変更を `git revert` など履歴を保持するコミットで戻す。
   両ファイルに一時変更が残っていないことを確認し、テストを実行してpushする。
4. 配備が対象Vercel Project・ブランチ・コミットに一致して `READY` になったことを確認する。
   配信JavaScriptまたはブラウザーの通信先から、実際に専用Supabaseを参照することを確認する。
   保護で配信物を確認できない場合は接続先を未確認とし、確認後に端末を登録する。

### 匿名端末からの到達確認

1. 専用Supabaseへの実際の接続を照合した後、匿名アクセスがVercelの保護に阻まれる場合は、対象の
   固定試験ホスト名と、ホスト全体が例外の対象となることを踏まえて匿名で到達可能になる公開範囲・
   期間を確認する。既存の承認範囲で扱えない場合は本人の承認を得る。
   承認を確認してから、Vercel の Deployment Protection で
   その固定ホスト1件だけを一時的に例外へ追加する。
   [Vercel の Deployment Protection Exceptions](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/deployment-protection-exceptions)
2. 端末を登録する前に、認証情報・Cookie・bypass情報を持たないブラウザーで、固定ホストの試験入口、
   公開 Live ページ、Manifest、Service Worker と必要な配信物に到達できることを確認する。
3. 試験終了時に今回追加した例外だけを削除し、匿名アクセスが再び保護されることを確認する。
   既存の別ホストの例外は保持する。後続 PR でも同じ試験ホストを使う場合は、例外追加前に継続期間と
   例外を戻す時点を記録し、途中の PR が終わった時点では閉じず、合意した試験の終了時に戻す。

無料枠の使用実績、固定試験ホストの到達性、ライブラリの Edge Runtime 互換性、OS の許可・
配達・タップ挙動、3分 TTL と30秒起動の実測は未確認。実装時に再確認する。今回は公式文書と
既存コードの調査・設計のみで、Hosted 設定、配備、実通知は実施していない。
