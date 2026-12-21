# CALLER Phase 3 ゲート記録（中断再開・練習結果・履歴・オフライン）

- ブランチ: `claude/brave-mendel-hn5fp2`（Draft PR #46）
- 前提: Phase 2 はオーナー承認の例外措置で完了（`caller-phase2-gate.md` §5。P2 の Codex 監査 3 / 3 は FAIL のまま記録）。
  Phase 3 の起点は `92c51f5`。
- 正本: 承認済み仕様書 v1.0 第 4・6・7 章（R04 / R10 / R12 / R13 / R14）、統合実装プロンプト「4. Phase 3」。
- Codex 監査の上限: Phase 3 は 3 回（Phase 1・2 の枠の流用・繰越・リセットなし。Phase 2 の例外措置は自動適用しない）。
- **状態: 停止（Codex 監査 3 / 3 FAIL・上限到達・未解決の指摘あり）。オーナー判断待ち。Phase 2 の例外措置は適用していない（§5 監査 3 / 3）。**

## 1. 着手前の確認: retry() の末尾処理の持越し（指示 §2）

懸念: 前回の再試行の末尾処理が次の再試行へ持ち越され、後続の保存が残っているのに busy を解く。

- 再現: **した**。手順は「保存の失敗 → 失敗中にさらに保存を積む → 再試行（列の途中の保存が失敗し、末尾の完了処理を含む後続が次の列へ持ち越される）
  → 再々試行」。再々試行の列の途中で、前回の再試行の末尾処理が走り busy を false にし、後ろの確定・終了の保存が残っているのに操作を受け付けた。
- 最小の再現テスト: `controller.lifecycle.test.ts`「再試行の途中の失敗で持ち越した保存が、次の再試行の途中で完了しても busy を解かない（再々試行）」。
  修正前のコードで失敗（busy が false）することを確認してから修正した。
- 修正（`8981dea`）: 再試行ごとに通し番号（`retryRound`）を振り、列の末尾で busy を解くのは、その番号が今も最新のときだけにした。
  関連テスト 193 件が成功。
- 確認した組合せ: 複数の失敗 / 再試行 / 再試行中の失敗 / 失敗中の中断・保存の追加 / 再々試行 / 後続の書込みを保留したままの操作ロック。

## 2. 影響範囲と受け入れ条件（実装前に固定）

### 2.1 変更する挙動・維持する挙動

- 追加
  - 保存: `src/storage/callerIndexedDbStore.ts`（IndexedDB 標準 API。DB `oas-caller`、ストア `sessions` / `visits` / `meta`。新規依存なし）。
  - 検証: `src/engine/caller/restore.ts`（保存値を試合の再生で検証する。破損・未知版・モデル不一致を判定し、消さない）。
  - 集計: `src/engine/caller/result.ts`（結果・履歴の指標。選手側は `stats.ts` を変更せずに使う）。
  - 進行役: `controller.ts` に再開（`restore`）を追加。保存のライフサイクル（Phase 2 で一本化したもの）はそのまま使う。
  - 画面: 設定画面の「続きから再開」、結果画面の詳細な指標と明細、履歴（一覧・詳細・個別削除・全削除）。
  - 保存先の契約: `loadActive` が確定済みの明細も返す。履歴の一覧・詳細・削除と、読めない進行中の明示的な削除を追加。
- 維持
  - 投擲エンジン・校正データ・戦術データ・着弾マーカー・採点仕様・既存 4 モード（モデルハッシュの対象は変更しない）。
  - Phase 2 の保存契約（sessionId + revision の比較つき書込み、1 トランザクションの確定・終了、終了の冪等性）。
  - 既存の保存キー（TRAINING / SIMULATION / 設定）。移行・変更・消去しない。

### 2.2 受け入れ条件

| ID | 条件 | 確かめ方 |
| --- | --- | --- |
| A1 | 確定は「明細の追加 + snapshot の更新」を 1 トランザクションで行い、途中で失敗したらどちらも残らない | 実 Chromium: 2 つ目の書込みを失敗させ、明細が無いことを確認 |
| A2 | 終了は「履歴への登録 + 進行中の解除 + 集計 + 100 件への整理」を 1 トランザクションで行い、途中で失敗したら進行中が残り履歴に無い | 実 Chromium: 同上 |
| A3 | トランザクションの完了（complete）より前に成功を返さない。失敗（abort・error・容量・拒否・利用不可）を保存済みと扱わない | 実装の構造 + 実 Chromium の容量超過（CDP で上限を設定） |
| A4 | sessionId と revision の両方が一致する書込みだけ通す。別の試合・別のタブ・古い revision の書込みと破棄は conflict で、相手を変えない | 共通の契約テスト（メモリ・IndexedDB）+ 実 Chromium の 2 接続・2 タブ |
| A5 | 競合したら進行を止め、保存先に触れずに設定へ戻り、保存先の最新を読み直して再開を選ばせる。タブ間で自動同期しない | 実 Chromium の 2 タブ E2E |
| A6 | 確定・終了の再試行で二重登録しない（確定は revision の比較、終了は sessionId で冪等）。結果が不明なまま保存先を見ずに再実行しない | 契約テスト + 構造（結果は complete / abort でのみ決まる） |
| A7 | 履歴と別の進行中を壊さない（履歴の削除・全削除は進行中に触れない。終了の再試行は後から始まった別の試合を消さない） | 契約テスト |
| A8 | 再開は最後に保存に成功した時点から。保存せずに続けた分があったら、その分が失われていることと再開地点を明示し、古い snapshot を最新と見せない | 単体 + 実 Chromium E2E |
| A9 | 再開後は同じ投擲・マーカー・残り・Leg 倍率・乱数・回答段階・誤答・時間で続く（再抽選なし。未開示の投・正解を出さない） | 単体（検証の再生）+ 実 Chromium の再読み込み E2E |
| A10 | 破損・未知のスキーマ・モデル不一致の保存は消さずに「再開できない」と表示し、利用者が確認したときだけ削除する | 実 Chromium: 生の値を書いて確認 |
| A11 | 履歴は完了・中止の直近 100 件。完了順で古いものだけ整理し、上限を画面で告知。個別削除・全削除は確認つきで、進行中は消さない | 契約テスト + E2E |
| A12 | 結果の指標（仕様 6.1）を手計算の fixture と照合（分母 0 と時間制限 OFF は「—」） | 単体 |
| A13 | 既存 4 モード・既存の保存キー・更新バナー・PWA・iframe・戻るの回帰なし。オフラインで再読み込みして再開できる | 既存 E2E + 追加 E2E |
| A14 | 新規依存・外部通信なし。履歴 100 件・長い Leg の保存量と書込み時間を測って記録する | 計測 |

## 3. 実装と検証の対応（受け入れ条件ごと）

| ID | 実装 | 検証（結果） |
| --- | --- | --- |
| A1 | `commitVisit`: 検査 → `visits.add` → snapshot の `put` を 1 つの readwrite（`durability: 'strict'`）で行う | 実 Chromium `caller-store.spec.ts`「確定は 1 トランザクション」: snapshot の put を 1 回失敗させ、明細が残らないこと（成功） |
| A2 | `finishSession`: 検査 → 集計つきの履歴行 → 進行中の解除 → 100 件への整理を 1 トランザクション | 実 Chromium「終了は 1 トランザクション」: 進行中の解除を失敗させ、進行中が残り履歴に無いこと（成功） |
| A3 | `run()` は `complete` を待ってから成功を返し、abort・要求の失敗・容量・拒否・利用不可を種類つきの失敗で返す | 実 Chromium: CDP で容量を絞った `quota`、IndexedDB の無い `unavailable`、別タブの版変更（成功） |
| A4 | 書込みはすべてトランザクションの中で sessionId（meta）と revision を検査。違えば abort して相手を変えない | 共通の契約テスト 9 件（メモリ + 実 Chromium の IndexedDB）、2 接続の競合（成功） |
| A5 | conflict は再試行・保存なしの続行を出さず「終了して設定へ」だけを出す。設定画面で保存先を読み直す | 実 Chromium 2 タブ E2E（成功）。単体 `CallerPage.resume.test.tsx`（成功） |
| A6 | 確定は revision の比較、二重の確定は `add` の ConstraintError → conflict。終了は sessionId で冪等。結果は complete / abort でのみ決まる | 契約テスト（終了の再試行・同じ visitId）（成功） |
| A7 | 履歴の削除・全削除は `finishedAt` を持つ（終わった）行だけ。終了の冪等は後から始まった試合の meta に触れない | 契約テスト（削除・全削除で進行中が残る）、E2E（全削除後も進行中が残る）（成功） |
| A8 | 再開は保存先の revision から（保存は書かない）。「保存せずに続ける」は sessionId + revision の印を残し、開き直したときに失われた分と再開地点を示す。印を書けなければその場で伝える | 単体（成功）、実 Chromium E2E（容量不足を注入 → 保存せずに続行 → 再読み込み）（成功） |
| A9 | 読込みは設定と seed からの再生で検証（明細・表示位置・開示中のビジット・コール済みスコア・状態）。再抽選しない | 単体 `restore.test.ts`（成功）、実 Chromium の再読み込み E2E で開示済みの各本・残り点が一致（成功） |
| A10 | 読めない保存は `unreadable`（理由つき）。削除は確認の後、読んだときの revision のままのときだけ | 実 Chromium（生の値）（成功）、単体（成功） |
| A11 | 履歴は 100 件（`CALLER_HISTORY_LIMIT`）。完了順で古いものから整理。画面に上限を表示。削除は確認つき | 契約テスト（101 件目で最古が消える）、E2E（成功） |
| A12 | `result.ts`（仕様 6.1）。選手側は `stats.ts` を変更せずに使う | 手計算の fixture `result.test.ts` 3 件（成功） |
| A13 | 既存のキー・モードに触れない。オフラインでの再読み込み再開 | 既存 E2E 全件 + 追加 E2E（オフラインで再読み込みして再開）（§4 の結果） |
| A14 | 新規依存なし（`package.json` 変更なし）。標準の IndexedDB のみ。外部通信なし | 計測（下記） |

計測（実 Chromium、2 プロジェクトとも同程度。いちばん弱いプリセットの 2 人 Bo9、377 ビジット）:
snapshot 1,909 バイト、確定の書込み 中央値 1.6 ms・最大 約 30〜32 ms、終了 平均 約 5.5 ms、
履歴 100 件の一覧 約 12 ms、保存先の使用量 約 1.49 MB。

## 4. Ponytail レビュー（Phase 3 の差分 `92c51f5..133a0e2`）

想定する負荷: 1 台の端末で 1 人が使う。タブは同時に数枚まで。

- **直すべきもの（Must fix）**: なし。
- **直したほうがよいもの（Should fix）**
  1. 「保存せずに続ける」の印を書けなかったとき、それを黙って捨てていた（`CallerPage.tsx` の `onContinueUnsaved`）。
     localStorage が使えない・満杯の端末では、開き直したときに「保存されていない進行があった」と出ない。
     → **修正済み**: 書けなかったらその場の警告に一文を足す。単体テストを追加。
- **あるとよいもの（Nice to have）**
  2. 履歴の削除で、明細を 1 件ずつ消している（`deleteSession`）。100 件 × 長い Leg の全削除では要求の数が多い。
     visitId が `sessionId:連番` なので範囲 1 回で消せるが、visitId の形に依存させることになるため**見送り**。
     全削除の時間は未計測。
- 判定: 出荷可（1 を修正済み）。

## 5. Codex 独立監査（P3、上限 3 回。gpt-6.2-sol・reasoning effort high・read-only）

範囲（オーナー指定）: IndexedDB 保存アダプタと、controller.ts と統合した後の保存ライフサイクル。

### 監査 1 / 3 — FAIL（対象 `668befd`、差分 `92c51f5..668befd`）

Blocker 1・Major 5・Minor 2。すべて再現テストを先に書き、修正前のコードで失敗することを確かめてから最小修正した。

| 指摘 | 修正 | 再現テスト |
| --- | --- | --- |
| Blocker 履歴の全削除・整理が `finishedAt` の索引だけで候補を選び、`finishedAt` が混じった進行中の行を消す | 候補は同じトランザクションの中で `state: 'finished'` かつ進行中の印が指していない行に限る（`finishedIds`）。全削除も meta を読む | 実 Chromium `caller-store.spec.ts`「履歴の削除・全削除は終わった試合だけを消し…」 |
| Major 1 「保存せずに続ける」の印が 1 件だけで、別のタブが古い revision で上書きすると新しい revision の警告が消える | 印は sessionId と revision の組ごとに残す（直近 20 件）。読込み時の一括消去をやめた | `callerUnsavedMarker.test.ts` |
| Major 2 読み込んだ試合の明示的な再開が、保存先の照合（保存の成功）を待たずに回答・開示・時計を進める | 再開は snapshot の保存が成功するまで busy（回答・開示・時計を止める）。競合なら失敗表示で止まる | `controller.phase3audit.test.ts`「Major 2」 |
| Major 3 行のキーと中の試合の sessionId の食い違いを見逃し、再開・破棄が別の id を指す | 読込みで両方を照合し、食い違えば unreadable（保存先の id と revision で削除できる） | 実 Chromium `caller-store.spec.ts`（unreadable の 4 件目） |
| Major 4 回答欄の未送信の入力が保存・復元されない（仕様 6.2「入力値」） | 入力中の文字列を pending の `draft`（段階つき、最大 16 文字、旧データは空欄）に入れ、次の snapshot で保存。再開時は同じ段階のときだけ入力欄に戻す。検証は形を確かめる | `controller.phase3audit.test.ts`「Major 4」、`CallerPage.resume.test.tsx`、実 Chromium `caller-resume.spec.ts`（再読み込み後に入力欄が戻る） |
| Major 5 中断・誤答・チェックポイントの書込みが終わっていなくても、更新の確認が「一時保存してある」と案内する | 終わっていない書込みの数から `saving` を出し、更新の確認の「未保存の進行がある」判定に含める | `controller.phase3audit.test.ts`「Major 5」 |
| Minor 1 最終ビジットの確定の再試行で、列の末尾の snapshot が先に終わると、終了の保存の途中でも busy を解き再試行を完了とする | 終了の保存が終わるまで busy を保つ（`finishing`）。再試行は列の後に積まれた終了の保存まで待って結果を返す | `controller.lifecycle.test.ts`（既存のテストに busy と完了判定を追加） |
| Minor 2 再開カードの「最終保存」が保存時刻でなく開始・確定の時刻 | snapshot の保存時に `updatedAt` を保存した時刻にする | `controller.phase3audit.test.ts`「Minor 2」 |

挙動の変更に合わせた既存テストの更新: 再開の保存が通るまで時計が進まないことを、`controller.test.ts`（時間のチェックポイント）と
`controller.lifecycle.test.ts`（再開後のチェックポイントの期限）に明記した（期待値を緩めたのではなく、保存の後に進むことを確かめる形にした）。

### 監査 2 / 3 — FAIL（対象 `20af83e`、差分 `92c51f5..20af83e`）

Blocker 2・Major 4・Minor 2。監査 1 と同じく、再現テストを先に書いて修正前のコードで失敗することを確かめてから最小修正した。

| 指摘 | 修正 | 再現テスト |
| --- | --- | --- |
| Blocker 1 履歴の行のキーと中の試合の sessionId が食い違うと、詳細の「削除」が中の id を指し、別の履歴を消す | `restoreHistory` に行のキー（sessionId）を渡して一致を必須にし、食い違えば「壊れている」。詳細は読み込んだ行のキーを持ち、削除はそのキーだけを指す | `restore.test.ts`、`CallerPage.resume.test.tsx`「Blocker 1」 |
| Blocker 2 進行中の印（meta）の sessionId が文字列でないと、全削除・整理がそれを「進行中なし」と読んで進行中の行を消す | meta は `activeId` でまとめて読む。空でない文字列以外は「壊れた印」とし、全削除・整理・削除は Conflict で止める。読込みは unreadable（sessionId 空・revision null）で返し、その組の破棄は印だけを消す | 実 Chromium `caller-store.spec.ts`「進行中の印や行が壊れていても…」 |
| Major 1 設定画面で読み込んだ試合を破棄している途中に、再開カードが残り、再開と破棄が競る | 破棄・新しい試合の開始は、保存先へ書く前に再開カードを閉じる | `CallerPage.resume.test.tsx`「Major 1」 |
| Major 2 最終ビジットの確定から終了の保存が終わるまで、更新の確認が「進行中なし」と扱う。未送信の入力は次の snapshot まで保存されない | 試合が終わって終了の保存が済むまでを進行中・未保存として伝える。入力欄の変更はその場で snapshot を積み、書込みが終わるまで `saving` | `CallerPage.resume.test.tsx`「Major 2」、`controller.phase3audit.test.ts`「Major 2b」 |
| Major 3 「保存せずに続ける」の印を読んで書き戻すため、2 つのタブが同時に付けると片方が消える | 印は (sessionId, revision) ごとに別のキーへ書く（読んで書き戻さない）。古いものから 20 件を超えた分だけ整理する | `callerUnsavedMarker.test.ts`（読込み中に別の印を差し込む） |
| Major 4 中が `finished` の進行中の行は unreadable なのに、破棄が「進行中の行」を要求して消せない | 破棄は保存先の id と revision の一致だけを要求する。中が `finished` なら行（履歴として残りうる）は消さず、進行中の印だけを外す | 実 Chromium `caller-store.spec.ts`（同上の後半） |
| Minor 1 破棄の再試行が成功しても、その後に無効になった（手放した）書込みの結果で `false` を返す | 再試行の結果は、列の確定と、そこから積まれた終了の保存だけで決める（無効になった後続の書込みは含めない） | `controller.phase3audit.test.ts`「Minor 1」 |
| Minor 2 確定の書込みが列で待たされても、snapshot の `updatedAt` が積んだ時刻のまま | 確定の書込みも書く時点の時刻を `updatedAt` にする | `controller.phase3audit.test.ts`「Minor 2」 |

テスト用ハーネスの修正: `raw()` が IndexedDB の同期例外（キーなしの put など）で止まり続けないよう、例外を reject に変えた（ハーネスだけの変更）。

検証（`20af83e` からの修正後、コミット前）: 単体 72 ファイル / 1452 件すべて成功、typecheck・lint 成功、build 成功、
CALLER の E2E（`caller-store` / `caller-resume` / `caller`）68 / 68 成功。

CI（`cd6a762`）: `lint / typecheck / test / build / e2e` 成功。全 E2E 362 / 362 成功（既存の不安定な `ux-audit.spec.ts:65` も今回は成功）。

### 監査 3 / 3（最終） — FAIL（対象 `cd6a762`、差分 `92c51f5..cd6a762`）→ 上限到達のため停止

Blocker 2・Major 4・Minor 3。オーナー指示（「上限到達時に未解決指摘があれば停止」「Phase 2 の例外措置を自動適用しない」）に従い、
**修正していない**。各指摘の該当箇所はコードの読取りで確かめたが、再現テストはまだ書いていない（実行での再現は未確認）。
Codex の記録では、監査 2 / 3 の修正（文字列キーと内部 ID の不一致の拒否、壊れた meta・`finished` 行を指す meta の印だけの解除、
破棄待ちの再開カードの無効化、入力直後の draft 保存、終了保存中の未保存の通知）は確認済みとされている。

| 重大度 | 指摘（未修正） | 該当箇所 | Codex の最小修正案 |
| --- | --- | --- | --- |
| Blocker 1 | 主キーが配列 `["B"]` の壊れた履歴行を、一覧が `String(row.sessionId)` で `"B"` に変換する。それを選ぶと正常な履歴 `"B"` の詳細が開き、削除で正常な行と明細が消える（A7・A11、仕様 6.2） | `callerIndexedDbStore.ts` `listHistory`、`CallerHistory.tsx` | 一覧で主キーを実行時に検証し、不正なキーの行は個別操作を無効にする |
| Blocker 2 | 履歴が 100 件あり、最古の行が `state: 'finished'` のまま未知の `schemaVersion` で読めない。そこで 101 件目を終えると、自動整理がその行と明細を確認なしに消す（「読めない保存は勝手に消さない」、仕様 6.2・R10） | `callerIndexedDbStore.ts` `finishedIds` / `finishSession` | 自動整理の削除候補を履歴として検証し、読めない行を外す |
| Major 1 | 試合を開いた後に、行の中の `sessionId` が別の値に変わる（キー・meta・revision はそのまま）。他タブからは unreadable だが、開いているタブの保存・破棄は `check()` を通って上書き・削除する（A4・A10、破損保護） | `callerIndexedDbStore.ts` `check` | 通常の更新・破棄の前に、同じトランザクションで内部 ID・スキーマ版・モデル版の整合を必須にする |
| Major 2 | 終了の保存が容量超過で失敗し「保存せずに続ける」を選ぶと、`finished: true` になる。結果画面は更新バナーへ進行中・未保存ともに `false` を渡し、確認なしで再読み込みできる（監査 2/3 Major 2 の残存経路。A8・A13、仕様 6.2） | `controller.ts`、`CallerPage.tsx`、`UpdateBanner.tsx` | 「結果画面を手放せる」と「履歴への保存に成功した」を分けて判定する |
| Major 3 | 印が 20 件ある状態の整理で、タブ A が古い `(S, r)` の印を削除候補に選んだ直後にタブ B が同じ印を付け直すと、A の削除で B の印が消える（監査 2/3 Major 3 の残存経路。Codex がメモリ上の Storage で再現） | `callerUnsavedMarker.ts` | 同一オリジン内で印の書込みと整理を一体として直列化する |
| Major 4 | 履歴の末尾の明細だけが欠けても、連番検査を通り、詳細が欠けた件数で再集計する（A10・A12、仕様 6.1・R13） | `restore.ts` `restoreHistory` | 保存された `completedVisits` と明細件数の一致を形の検証に加える |
| Minor 1 | 中止で破棄待ちのまま中断 snapshot が積まれ、破棄も失敗した後の再試行で、破棄は成功しても手放した後の snapshot の `false` で `retry()` が `false` になる | `controller.ts` `retry` | 成功した破棄の結果を、その後に無効化された書込みより優先する |
| Minor 2 | 最終確定の snapshot は書いた時刻（例 120000）になるが、続く終了保存の `finishedAt` は積んだ時刻（例 1000）のまま | `controller.ts` `confirm` / `finish` | 確定で書いた時刻を成功後のセッションに引き継ぎ、履歴化に渡す |
| Minor 3 | `sessionId: "corrupt"` の保存は成功するが、読込みで壊れた meta と取り違えられ、破棄すると meta だけ消えて行が残る（通常の画面は 16 進の id を作るため、アダプタ契約上の問題） | `callerIndexedDbStore.ts` `activeId` | 破損を sessionId と衝突しないタグ付きの型で表す |

Codex が確認できなかったとした事項: ブランチ・HEAD と差分の独立照合、実 Chromium での再実行（原子性・容量超過・2 タブ・オフライン）、
`npm run verify` と全 E2E の再実行（実装担当の記録による）、履歴全削除の所要時間・CPU・メモリ・draft 保存追加後の書込み頻度の実測。

**停止理由**: Phase 3 の Codex 監査枠（3 回）を使い切り、未解決の指摘（Blocker 2・Major 4・Minor 3）が残っている。
追加の修正・監査・例外措置はオーナーの判断を待つ。
