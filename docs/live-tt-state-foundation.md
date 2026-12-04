# Live TT state foundation runbook

この文書は`20261019154519_live_timetable_state_foundation.sql`で追加する
backend foundationの契約と、使い捨て環境での検証境界を記録します。PR #78のbackend
foundation単体では、認証済み運営者向け画面やRealtime同期UIを実装していませんでした。
使い捨て環境でbackend契約を検証できたことを、本番環境での運用準備完了とみなしては
いけません。

PR #79では、認証済み運営者向けLive TT画面、Realtime購読、認可付きreadによる状態取得、
通信障害時の再取得・bounded retryを実装しています。Hosted環境でのAuth / HTTP / Realtimeと
実機の確認範囲は [Live TT operator UI](./live-tt-operator-ui.md) を参照してください。
サークル員向けのログイン不要な閲覧専用UIは、閲覧側の実装を
[公開リンクの閲覧画面](#公開リンクの閲覧画面) に記録しています。

`20261021050414_live_timetable_operator_ui.sql`適用後は、viewerもownerから明示割当を
受けたStageを操作できます。割当時の`granted_role`と現在のWorkspace roleが一致する
ことに加え、割当時と現在の認可epochが一致する場合だけ有効です。roleを元へ戻しても
古い割当は復活せず、role変更後はownerの明示再割当が必要です。また`is_published`はLive進行
の有効化、`public_view_enabled`は匿名公開のopt-inとして分離されます。

## データ境界

- Cloud Event Snapshot V1は編集用の正式データのままです。
- Live投影は`live_timetables`、Stageは`live_timetable_stages`、進行Entryは
  `live_timetable_entries`、Stage operatorは`live_timetable_stage_operators`へ保存します。
- Live操作は`cloud_events`のSnapshot/revision、Workspace generation、Workspace Master、
  Snapshot V2を書き換えません。
- Event削除は対応するLive TTが存在する間、外部キー`ON DELETE RESTRICT`で拒否されます。
  Live記録の削除・保存期間・監査exportは未実装です。Workspace削除もLiveが残る限り
  fail closedになるため、運用上の削除手順は後続PRで定義します。

投影はbackendで認証済みのownerが要求し、Edge Functionがservice-role限定のsource RPC
からSnapshot V1を読みます。browser requestはSnapshot本文を指定できません。Edge側は
既存V1 parserと`calculateStageTimeline()`で日・Stage・Section・Performance・Breakを
正規化し、commit RPCはEvent rowを再lockしてrevisionとPostgreSQL `jsonb::text`の
SHA-256 fingerprintを再照合します。置換は未公開・未開始に限定し、古いStage operator
割当を引き継ぎません。

投影Edgeの不存在分類は、元Cloud Eventを取得できない`P0002`を`EVENT_NOT_FOUND`、
元Eventは存在するが`replace`対象のLive TTがない`P0003`を`LIVE_NOT_FOUND`として
区別します。メッセージ文字列には依存せず、他のLive RPCが使う`P0002`の意味は変更しません。

## 認可とCAS

- owner: 投影作成/置換、公開切替、operator割当、全Stageの開始/終了
- editor: 明示的に割り当てられたStageの開始/終了だけ
- viewer: 認証済みreadと、viewerとして明示割当されたStageの進行操作。割当時roleと現在roleの不一致は拒否
- outsider/anon: Workspace内部read/write不可
- 公開閲覧: 推測困難な`public_id`を知り、`is_published=true`かつ`public_view_enabled=true`の場合だけ、allowlist DTOをread可能

RPC契約は次のとおりです。すべて`SECURITY DEFINER`かつ空の`search_path`を使用し、
PUBLIC EXECUTEを明示的に取り消します。tableへのbrowser直接writeは許可しません。

| RPC | EXECUTE | actor | 契約 |
| --- | --- | --- | --- |
| `load_live_timetable_projection_source` | `service_role` | Edgeが`auth.getUser()`で確定したUUIDを引数で渡し、DBでownerを再検証 | 保存済みV1、revision、PostgreSQL JSONB digestだけを返す |
| `create_or_replace_live_timetable_projection` | `service_role` | 同上 | owner、元Event、digest、revision、置換条件をtransaction内で再検証 |
| `load_live_timetable_authorized` | `authenticated` | `auth.uid()` | 現在のowner/editor/viewerだけ。operator一覧はownerだけ |
| `load_live_timetable_public` | `anon`, `authenticated` | actorなし | 公開UUID 1件、公開中、allowlist DTOのみ |
| `set_live_timetable_publication` | `authenticated` | `auth.uid()` | ownerだけ、management revision CAS |
| `set_live_timetable_stage_operator` | `authenticated` | `auth.uid()` | ownerだけ。割当先は現在のeditor/viewer、割当時role・認可epoch snapshot、management/projection CAS |
| `start_live_timetable_entry`, `end_live_timetable_entry` | `authenticated` | `auth.uid()` | owner、または現在role・認可epochが割当時と一致する対象Stageのeditor/viewer |
| `find_live_timetable_for_event_authorized` | `authenticated` | `auth.uid()` | member-only。Event名・保存revision・Live IDだけを返しSnapshot本文を返さない |
| `list_live_timetable_operator_candidates` | `authenticated` | `auth.uid()` | owner-only。現在のeditor/viewerのUUID・表示名だけを返す |

内部helperと共通transition関数は`anon`、`authenticated`、`service_role`のいずれにも
EXECUTEを与えません。権限はrole membership経由の実効権限とcolumn ACLを含めてmigration
guard、preflight、catalog regressionで検査します。

すべての開始/終了は`projectionVersion`とStage `revision`を必須CASにします。Stage rowを
`FOR UPDATE`した後にrevision・状態・先頭pending/current entryを再検証し、そこで初めて
`clock_timestamp()`を取得します。同一Stageは直列化し、異なるStageはLive rowの共有lock
を使うため独立に進行できます。開始は先頭pending Entryだけ、終了は現在in-progressの
Entryだけです。PerformanceとBreakはいずれも手動操作です。skip、cancel、時刻訂正は
未実装であり、例外時のoperator判断手順を後続PRで必ず追加します。

mutationのlock順序は経路ごとに固定します。

- 進行: caller membership → Live `FOR SHARE` → editor割当 `FOR SHARE` →
  対象Stage `FOR UPDATE` → 対象Entry
- 公開: caller membership → Live `FOR UPDATE` → Realtime通知用Stage更新
- operator管理: caller/割当先membershipをuser UUID順 → Live `FOR UPDATE` →
  対象Stage `FOR SHARE` → assignment変更
- 投影作成/置換: caller membership → 元Cloud Event `FOR SHARE` →
  Live `FOR UPDATE` → 既存StageをUUID順で`FOR UPDATE` → assignment/Stage差替え

Stage revisionの最終CAS、先頭pending/current entry、公開状態、projection version、現在の
membership/operator権限をlock後の状態で判定します。Entry更新とStage revision増加は同じ
transactionです。通信応答が失われてもmutationを自動再送せず、専用read RPCで確定状態を
再取得します。CASは競合検出であり、ネットワーク越しのexactly-once保証ではありません。

## ReadとRealtime

認証read RPCと公開read RPCは、Live rowをlockしてからStage rowを安定順でlockし、一つの
transaction内で整合したDTOを組み立てます。公開DTOにWorkspace ID、内部Event/Stage/
ScheduleItem ID、actor UUID、operator割当、Member/PA/Duty、自由記述Break名を含めません。

Realtime対象は`live_timetable_stages`だけです。publicationのcolumn listも、主キー、
Workspace/Live識別子、projection/Stage revision、進行状態、更新時刻の7列に限定し、
Section・予定時刻等の投影本文を通知へ含めません。`authenticated`へSELECTを与え、RLSで
現在のWorkspace memberに限定します。通知は再取得のきっかけにすぎず、payloadを正式状態
として適用しません。anon公開画面へPostgres Changesの購読権限は与えません。PR #79の
認証済み運営者向け画面は、通知後に認可付きread RPCを再取得し、切断中はbounded polling、
再接続時は即時再取得を行います。公開画面は公開readのpollingで同期します。
Broadcast/Presenceは使用しません。

固定依存`@supabase/supabase-js@2.117.2`での検証購読は、`postgres_changes`の`select`へ
7列を**文字列配列**で渡します。publicationの列指定やclient側の`select`は漏えいを減らす
補助であり、認可境界はtable SELECTとRLSです。2026-10-20のローカル実配信では、明示的な
`select`を省くとpublicationの列指定より広いrow payloadが届く互換性差を観測したため、
PR #79の購読でも省略しません。DELETEはPostgres ChangesのRLS filteringに制限があり、
同じ検証で
許可済みmemberにもDELETE通知が0件でした。Stage削除を含め、DELETE通知だけで画面状態を
確定せず、再接続・投影差替え・visibility復帰時の認可付き再取得を必須にします。

同画面では、初回購読成立・再接続・タブ復帰のたびに専用read RPCを再取得します。通知と
readが交差した場合は、取得開始時のrevisionより新しい通知を記録して追加取得し、古い応答で
画面を巻き戻しません。Workspace scope/visit変更後の完了は破棄し、membershipまたは操作権限
喪失時は操作を停止して権限状態を再取得します。通信断中のmutation queueは作りません。
最終同期時刻とstale表示を出し、pollingは重複を抑止してbackoffし、非表示・scope変更・権限
喪失で停止します。公開polling/Realtimeの同時接続数と負荷はHosted公開前に別途検証します。

## Edge Function

このfoundationを使い捨て環境で検証するときだけ、次を型検査・配備します。

```powershell
deno check --frozen `
  --config supabase/functions/create-live-timetable/deno.json `
  supabase/functions/create-live-timetable/index.ts
supabase functions deploy create-live-timetable --project-ref '<DISPOSABLE_PROJECT_REF>'
```

FunctionはBearer tokenを`auth.getUser()`で検証し、service-role keyはFunction環境だけで
使用します。`--no-verify-jwt`、frontend/Vercelへのservice-role key設定は禁止です。

### 専用local Auth / HTTP / Realtime smoke

このrunnerはAPI `56121`、PostgreSQL `56122`の新規loopback環境だけを許可し、引数
`--confirm-disposable`を必須にします。Auth userとWorkspace/Eventは実行ごとにランダム生成し、
正常・異常終了時に専用fixtureだけをcleanupします。既存環境やHostedの値を渡してはいけません。
別PowerShellで同じ使い捨てprojectのFunctionをJWT検証有効のままserveしてから実行します。

```powershell
# Terminal 1: <DISPOSABLE_ROOT> はAPI 56121 / DB 56122の専用projectだけ
supabase functions serve create-live-timetable `
  --workdir '<DISPOSABLE_ROOT>'

# Terminal 2: 値は同じ専用projectから取得し、画面・履歴・ログへ出力しない
$env:LIVE_TT_SMOKE_SUPABASE_URL = 'http://127.0.0.1:56121'
$env:LIVE_TT_SMOKE_ANON_KEY = '<DISPOSABLE_ANON_KEY>'
$env:LIVE_TT_SMOKE_SERVICE_ROLE_KEY = '<DISPOSABLE_SERVICE_ROLE_KEY>'
$env:LIVE_TT_SMOKE_DATABASE_URL = `
  'postgresql://postgres:<DISPOSABLE_PASSWORD>@127.0.0.1:56122/postgres'
pnpm test:live-timetable-http-realtime-smoke

Remove-Item Env:LIVE_TT_SMOKE_SUPABASE_URL
Remove-Item Env:LIVE_TT_SMOKE_ANON_KEY
Remove-Item Env:LIVE_TT_SMOKE_SERVICE_ROLE_KEY
Remove-Item Env:LIVE_TT_SMOKE_DATABASE_URL
```

PASSには実Auth JWT、Edge HTTP、backend-only RPC、repository parser、owner/editor/viewerの
UPDATE通知positive control、接続中viewerのmembership取消後にownerだけへ届くdistinct UPDATE、
取消済みviewerの認可read拒否、outsider/anonへの非配信、空白EventDay labelの`null`正規化、
`EVENT_NOT_FOUND`/`LIVE_NOT_FOUND`の区別、公開DTO allowlist、bigint revision、Cloud Event本文/
revision/generation不変、membership復元後の厳密cleanupをすべて含みます。viewerへの通知0件は
ownerへの同一UPDATEのpositive deliveryを確認した場合だけ認可証拠にします。DELETE通知の観測数は
診断値であり、0件を認可PASSの根拠にはしません。Hostedでの結果にも読み替えません。

## 使い捨てPostgreSQL検証

既存DBをresetせず、新規のSupabase互換PostgreSQL 17へ全migrationをfresh適用します。
接続先、port、database名を目視確認し、共有・staging・productionには実行しません。

```powershell
$env:ACAPPELLA_TT_TEST_DATABASE_URL = `
  'postgresql://postgres:<PASSWORD>@127.0.0.1:<NEW_PORT>/postgres'
$env:ACAPPELLA_TT_DBLINK_DATABASE_URL = `
  'postgresql://postgres:<PASSWORD>@<DISPOSABLE_DB_HOST>:5432/postgres'

psql $env:ACAPPELLA_TT_TEST_DATABASE_URL `
  -v ON_ERROR_STOP=1 `
  -f supabase/tests/live_timetable_state_foundation.sql
psql $env:ACAPPELLA_TT_TEST_DATABASE_URL `
  -v ON_ERROR_STOP=1 `
  -v "test_db_url=$env:ACAPPELLA_TT_DBLINK_DATABASE_URL" `
  -f supabase/tests/live_timetable_state_foundation_concurrency.sql
```

最初のfixtureは単一transactionで`ROLLBACK`します。並行fixtureは複数connectionからlockを
観測するため一時的にcommitし、開始時に固定fixtureが存在すれば停止し、正常終了時だけ
固定IDを厳密cleanupします。中断時は対象ID・名称・関連行を検査し、別データが混在して
いれば削除してはいけません。

Catalog regressionはLive tableのRLS無効化、追加のpermissive SELECT policy、browser write、
継承権限、backend RPC露出、Realtime publication欠落・配信列拡大をtransaction内で破損させ、
read-only preflightがfail closedになり、rollback後のbaselineが復帰することを確認します。
実DBで未実行の間は、SQL fixtureの存在やNode静的テストだけをPostgreSQLでの成功証拠として
扱いません。

## 公開リンクの閲覧画面

`/?view=live#<publicId>` はCloud認証より手前で閲覧画面を起動します。URLとCloud設定が
有効な場合に、ブラウザーのAuthセッションを初期化しないPublishable Key専用の
クライアントで既存の `load_live_timetable_public` を呼びます。
進行と閲覧公開が両方ONの間、URLを知る人は転送先も含めて閲覧できます。
初版は既存Public DTOを採用し、API応答には全開催日・全Stageの演目名、予定・実時刻、
Section名・予定時刻が含まれます。公開停止後に再公開する際は同じURLを使う方針です。

画面にイベント名、開催日・Stage選択、現在・次・その次の枠、必要に応じた次の出演、
進行一覧と予定・実時刻を表示します。開催日の初期表示はイベント時間帯で当日を優先し、
再取得時は存在する選択を維持します。選んだStageの進行順に表示し、日またぎに日付の差を
付けます。Section情報はAPI応答に含まれ、画面では省略します。
現在の枠はカードで示します。演奏中はバンド名を最も大きく表示し、一覧の現在行にも
青系の背景と「演奏中」を付けます。休憩中はカードと一覧に「休憩中」を表示します。
次の枠はDTOの `nextEntryPosition`、その次の枠は同じStageの後続する未開始枠から、
positionが最も小さい枠を選びます。休憩も1枠として数え、Section境界を越えます。
次が休憩のとき、表示済みの枠と同じpositionの「次の出演」は省略します。
次・その次は現在の枠の下にまとめ、予定開始・終了時刻を表示します。

同時取得は1件で、表示中は成功から30秒後に取得します。非表示・オフライン時は
定期取得を止め、取得中の通信を中断します。タブ・回線復帰時に再取得し、通信は10秒で
中断します。通信失敗時は前回取得時点の情報であることを表示し、最後の成功から
45秒経過すると進行内容を隠します。期限は通信の待機とは独立し、タブ復帰時にも判定します。
`NOT_FOUND` は内容を破棄して定期取得を止めます。手動更新で取得できたら定期取得を
再開します。不正応答は即時に内容を破棄します。閲覧データはメモリ内に保持します。

### 進行のお知らせ

現在・次の枠の下、進行一覧の上にある折りたたみ欄です。初期状態は閉じており、開くと
選択中の開催日・Stageの最新5件を表示します。残りがある場合は一覧の手前にあるボタンで
同じStageの全件を表示できます。
開催日・Stageの切替や投影版の差し替えで欄は閉じます。同じ投影版の進行更新・再取得では
開閉と全件表示の状態を維持します。

同じ公開DTOの実開始と実終了をそれぞれ1件とし、保存時刻の新しい順に並べます。表示には
イベント時間帯での日付・時刻を使います。HTMLの `time` 要素の日時属性はミリ秒精度のUTC ISO形式に
正規化し、並べ替えには保存された時刻のミリ秒未満の精度も使います。同時刻は枠のpositionが
大きい順に並べ、同じ枠では終了を先に表示します。この順序で操作の前後関係は判断できません。演目名はDTOの表示名、
休憩は「休憩」を使います。記録が空の場合は「まだ進行の記録はありません」と表示します。

一覧はその時点のDTOから毎回組み立てます。取得の間に開始と終了が両方保存された場合は
2件を表示します。通信失敗中は既存の鮮度表示に従い、45秒の期限切れ、公開停止の応答、
公開IDの変更で古い内容を破棄します。進行実績の表示用で、送信・配達・既読・監査の履歴は
保持しません。端末通知の構成は[後続のWeb Push設計](live-tt-web-push-design.md)を参照してください。

### 合成データでのローカル確認

依存インストール済みの状態でリポジトリルートから実行します。

```powershell
node scripts/previewPublicLiveTimetable.mjs
```

端末に表示されたURLを開きます。既定の5180番を使用中なら、`--port 5183` を追加して起動できます。
ローカルViteが既存の公開RPCと同じURL・応答形式で合成DTOを返します。
実際のCloud設定は読み込まず、Supabaseへの接続はありません。初日の「メインステージ」
で演奏中・次の休憩・その次の枠・日またぎを確認できます。「長い名称の例」では演奏中と
その次の枠の折り返しに加え、「進行のお知らせ」を開いて長い名称・日またぎの実時刻・
同時刻の並び・5件から全件への切替を確認できます。初日の「サブステージ」で記録なし、
「休憩中の例」で休憩のお知らせと次の枠が残り1件の表示を確認できます。
2日目のメインステージ・サブステージ・ホールは、順に次の開始待ち・
開始前・終了の例です。存在しないUUIDには `null` を返します。終了は Ctrl+C です。

### Ownerによる閲覧公開管理

#17 `20261127141022_live_timetable_public_view_management.sql` は
`load_live_timetable_authorized_with_public_view(uuid)` と
`set_live_timetable_public_view(uuid,text,boolean)` を追加します。新しいreadはロックを保持した
同じトランザクションで、従来の認可DTOを `timetable` に、Ownerの実効公開状態を
`publicViewEnabled` に返します。Editor／Viewerには公開状態をJSON `null` で返します。
旧認可read・進行切替・Stage操作の引数と応答形式は従来どおりです。

閲覧公開と進行切替は同じ管理関数を使い、現在のOwner所属 → Live行 → Stage通知用更新の
順にロックします。担当割当と共通のmanagement revisionを文字列で照合します。現在の
revisionと状態が一致する再指定は成功し、revisionと時刻は据え置きます。値が変わる場合は
management revisionを1進め、Stageの通知用 `updated_at` を更新します。Stage revision、
演目と実時刻、割当、Cloud保存内容は保持します。

開始にはLive進行ONが必要です。閲覧公開の停止では進行を維持します。
進行OFFは閲覧公開OFFと同時に確定し、進行再有効化後の公開にはOwnerの明示操作が必要です。
#16で進行OFFのまま残っていた公開フラグがあっても、実効公開はOFFで、進行の再有効化時に
フラグをOFFに揃えます。公開IDは再公開でも維持します。新しいブラウザー用RPCは
`authenticated` に明示付与し、状態変更はDB内部でOwnerに限定します。

専用ProjectとPreviewでの適用順序、実端末と負荷の確認は
[専用HostedとPreviewへの閲覧公開管理の反映](live-tt-deployment.md#11-専用hostedとpreviewへの閲覧公開管理の反映) を参照してください。

## 後続PRへ残すもの

- skip/cancel/実時間訂正と監査履歴
- Live記録の削除・保存期間・export
- 公開IDのrotate/revoke
- Hosted Auth/HTTP/Realtimeの検証拡充（実施済み範囲はoperator UI runbookを参照）
- 実機・学内Wi-Fiでの長時間接続、再接続、background動作の運用検証
- 障害時の現場手順、誤操作時の復旧手順

Cloud V2 backfill/Atomic CutoverはLive TTとは独立です。このrunbookから実行しません。
