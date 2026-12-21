# CALLER Phase 2 ゲート記録（練習画面・着弾表示・回答判定）

- ブランチ: `claude/brave-mendel-hn5fp2`（Draft PR #46）
- 前提: Phase 1 はオーナー承認の例外措置で完了（`caller-phase1-gate.md` §7・§7.1。P1 の Codex 監査 9 / 9 は FAIL のまま記録）。
  Phase 2 の起点は `d1449ec`（検証スクリプトの安全化。CI 成功）。
- 正本: 承認済み仕様書 v1.0 第 2・4・5 章、統合実装プロンプト「3. Phase 2」。

## 1. 変更する挙動・維持する挙動

- 追加
  - 導線: `#/caller`、ヘッダーのモード切替（5 列）、ホームのカード、メニュー、パンくず。
  - 画面: `src/pages/CallerPage.tsx` / `.css`（設定・練習・Leg の結果・試合の結果・中断・長い Leg の確認・保存の失敗）。
  - エンジン: `session.ts`（純粋な状態機械）、`controller.ts`（状態機械と保存アダプタの進行役）、
    `displayPlacement.ts` の `assignDisplay`（表示位置の割当て）、`settingsInput.ts`（設定の検証）。
  - 保存: `src/storage/callerMemoryStore.ts`（`src/test/` から移動。Phase 2 の製品とテストが使うメモリ実装）、
    `src/storage/callerSettings.ts`（設定の保存。新しいキー `oas.caller.settings.v1`）。
  - 盤面: `Dartboard` に CALLER 専用のマーカー種別 `caller` を追加（既存の `aim` / `hit` / `past` は不変）。
- 維持: 既存 4 モード・戦術データ・ルート評価・既存の保存キー・SIMULATION のマーカー・iframe / postMessage・配布経路。
  モデルハッシュの対象（ability / aimPolicy / match / persona / rng / stats と係数表、その import 閉包）は変更なし
  （`calibrationReport.test.ts` の再計算が一致）。
- ヘッダーの最小修正: 5 列に変更し、幅 30rem 以下では字幅だけを詰める（72%。22rem 以下は 62%）。
  実測で 195 / 280 / 320 / 360 / 390 / 430 / 600 / 768 / 1024 / 1440px のすべてで、モード名の省略・折り返し・横スクロールなし。
- Phase 2 の制限（Phase 3 で解消）: 保存先はメモリなので、再読み込み・タブを閉じると進行中の練習は消える（設定画面に明記）。
  結果画面は回答したビジット数・一度で正解・誤答のみ（詳細な集計・履歴は Phase 3）。

## 2. R 項目の対応（Phase 2 の範囲）

| R | Phase 2 での状態 | 証跡 |
| --- | --- | --- |
| R03 | 合格 | `session.test.ts`（通常 60・0 と BUST・BUST / GS の専用ボタン・数値 0 の誤答・早期終了・正解まで再回答・超過後も正解必須）、`controller.test.ts`、E2E「固定 seed の 1 Leg を最後までコール」 |
| R04（表示） | 合格 | `controller.test.ts`（誤答・入力エラー・時間の有無で投擲列が同じ）、`session.test.ts`、E2E（画面の正解を同じ seed のエンジンで事前計算して一致） |
| R08 | 合格 | `displayPlacement.test.ts`（実エンジン 10,800 ビジット・盤面 2 万投超で違反 0、乱数 1 万点 × 同一点 3 投、全 82 区画 × 中心 3 投、OUT / BOUNCE OUT の別枠、固定 3 スロット fallback）、E2E（マーカーの computed style: 実効半径 ≤ 3.5・影 / アニメーションなし・描画 1 要素）、既存 SIMULATION の E2E 合格 |
| R09 | 合格 | `session.test.ts`（期限ちょうど 10,000ms は非超過、10,001ms で超過、開示中・中断中は加算なし）、`controller.test.ts`（1 秒ごとのチェックポイント・中断中は進まない・連打 / 古い visitId の無視・確定の保存中の中断を保持）、E2E（制限 1 秒で超過表示・非表示で自動中断・明示再開） |
| R12（画面） | 合格（Chromium） | E2E: 幅 320 / 360 / 390 / 768 / 1024 / 1440 × ダーク / ライトで横スクロール・重なり・入力の隠れなし、`a11y-audit` の 195 / 320px に `#/caller` を追加、ナビ 5 モード・ホーム・メニュー・戻る |
| R10・R13（結果）・R14（統合） | Phase 3 | — |

実機（iOS の数字キーボード・Safari）は未確認。

## 3. 品質ゲート

| 項目 | 結果 |
| --- | --- |
| lint / typecheck / build | 合格 |
| unit test | 62 files / 1,377 tests 合格（`a1a82e6`）。監査 1 の修正後は 63 files / 1,387 tests 合格 |
| e2e | caller / a11y-audit / simulation の 134 件合格（`a1a82e6` のビルド）。全件は `540d760` で 331 / 332（失敗は既存の `ux-audit.spec.ts:65`。origin/main のビルドでも同じ 785.9px で失敗することを再測定）。監査 1 の修正後: caller + a11y-audit 64 件合格、全件 330 / 332（失敗 2 件はどちらも既存の `ux-audit.spec.ts:65` の desktop / mobile） |
| GitHub CI | `540d760`: lint / typecheck / test / build / e2e 成功 |
| Ponytail レビュー | 指摘 3 件（確定の保存中の中断が消える・破棄失敗時の例外・枠のフォーカス）をすべて修正。1 件目は再現テストを追加し、修正前に失敗することを確認。監査 1 の修正差分のレビューは指摘なし。監査 2 の修正差分は、点検中に見つけた 1 件（失敗中に積まれた保存の取りこぼし）を修正し、ほかは指摘なし |

## 4. Codex 独立監査（P2、上限 3 回）

### 監査 1 / 3 — FAIL（対象 `a1a82e6`、差分 `d1449ec..a1a82e6`）

Blocker 0・Major 6・Minor 4。すべて最小修正し、再現テストは修正前のコードで失敗することを確認した。

| 指摘 | 修正 | 再現テスト |
| --- | --- | --- |
| Major 1 確定保存の再試行中に同じビジットを二重確定できる | 再試行の完了まで `busy` で進行を止める（開示のタイマーも busy 中は待つ） | `controller.test.ts`「再試行している間は…二重に確定しない」 |
| Major 2 終了保存の完了前に結果から次の試合を始められる | `start` / `close` は busy 中に拒否。結果の操作は保存中は無効にし「結果を保存しています…」を表示 | `controller.test.ts`「終了の保存が終わるまで…」 |
| Major 3 保存失敗から中止すると同じタブで新規開始できない | `abandon` は自分が保存した進行中（revision 一致）を `discardActive` してから戻る。破棄に失敗したら失敗の表示に戻す。conflict では保存先に触れない | `controller.test.ts`「保存の失敗から中止すると…」 |
| Major 4 設定画面での破棄の失敗が表示されない | 保存の失敗中は設定画面ではなく練習画面の失敗表示（再試行 / 保存せずに続ける / 中止）を出し、破棄の成功後にだけ設定へ戻る | `CallerPage.test.tsx`（修正前は失敗表示が見つからない） |
| Major 5 同じ段階の連打・同じ投の開示イベントの再送 | 開示は投の番号 `reveal(visitId, index)` で 1 回だけ。回答は「visitId・段階・内容」が直前と同じなら無視（多重送信の無効化。別の試行を挟めば新しい試行） | `controller.test.ts`「多重タップ」、開示の再送 |
| Major 6 画面離脱直前の回答時間・超過確定時の保存 | 中断を練習画面側へ移し、時計を精算してから中断を保存。超過が立った瞬間にもチェックポイントを保存 | `CallerPage.test.tsx`（修正前は 0ms）、`controller.test.ts`「超過が確定した瞬間」 |
| Minor 1 2 人戦の Leg 100 ビジット | 両者の当該 Leg のビジット数の合計で判定 | `session.test.ts`（seed 5・入門同士で 50 + 50 回目に確認） |
| Minor 2 0.6 秒の確定表示に結果と更新済みスコアが出ない | 正解したら直ちに確定を保存し、成功後に結果（得点 → 残り / BUST / GAME SHOT）と更新済みスコアを 0.6 秒表示してから次へ（`hold` / `release`） | `controller.test.ts`「hold」、E2E（確定表示中に結果・LEFT・直前得点を確認） |
| Minor 3 時間超過後に残り 0 秒が出ない | 「残り 0 秒・時間超過」と表示 | E2E（制限 1 秒） |
| Minor 4 R08 の fallback と開示途中の座標保持の直接検証がない | fallback 回数を `> 0` に。T6 の 1 点に 3 投で固定スロットへ切り替わる決定的なケースを追加。E2E で 1 Leg の間、DOM の変化ごとに同じ id のマーカー座標が変わらないことを確認 | `displayPlacement.test.ts`、E2E |

### 監査 2 / 3 — FAIL（対象 `eb524da`）

前回の 10 件は「解消」と確認された（Major 3 / 4 / 6 と Minor 1 は、修正の周辺に新しい経路が残ると指摘）。今回の指摘は Blocker 0・Major 4・Minor 4。
すべて最小修正し、再現テストは修正前（`eb524da`）のコードで失敗することを確認した。

| 指摘 | 修正 | 再現テスト |
| --- | --- | --- |
| Major 1 破棄の失敗後に「保存せずに続ける」で新規開始できなくなる | 破棄の保存の失敗では「保存せずに続ける」を出さず、「再試行」か「やめる」（元の中断中の試合と revision を保持。中止からの破棄なら元の保存の失敗の選択肢へ戻す）だけを選ばせる | `controller.test.ts`「破棄の保存に失敗したら…」「中止での破棄に失敗して…」、`CallerPage.test.tsx` |
| Major 2 破棄の保存中に二度目の破棄 | `discard()` は保存の途中・失敗中は受け付けない。設定画面の開始・再開ボタンは保存の途中は無効 | `controller.test.ts`「二度目の破棄を受け付けない」、`CallerPage.test.tsx` |
| Major 3 確定の保存の失敗後に中断してから再試行すると、画面と保存先で中断状態が食い違う | 確定の書込み内容を書く時点で決める（その時点で中断中なら中断として書く） | `controller.test.ts`「確定の保存に失敗した後に中断してから再試行すると…」 |
| Major 4 非表示のまま練習画面が開くと背景で開示が進む | 練習画面を開いた時点で非表示なら直ちに中断する | `CallerPage.test.tsx`「非表示のまま練習画面が開いたら直ちに中断」 |
| Minor 1 長い Leg の確認を中断・再開で飛ばせる | 再開時、次のビジットの前で Leg のビジット数（両者合計）が 100 の倍数なら確認に戻す（保存された状態だけから決まる） | `session.test.ts`「長い Leg の確認の前後で中断・再開しても…」 |
| Minor 2 表示の割当不能から中止しても停止画面に留まる | 中止を受け付けた時点で表示の停止を解き、終了保存の結果へ進める | `controller.displayError.test.ts`（表示位置の割当だけを失敗させる） |
| Minor 3 StrictMode では開始しただけで中断する | 画面を離れたときの中断を、Effect の再実行と区別する（後始末で時計だけ精算し、同じ画面が戻らなかったときだけ中断） | `CallerPage.test.tsx`「StrictMode…」 |
| Minor 4 開始できた直接入力値が次回の設定で消える | 設定は前後の空白を除いて保存する（開始時の検証と同じ扱い） | `settingsInput.test.ts`「空白を除いて保存し…」 |

自己点検で見つけて同時に直したもの: 保存の失敗中に後ろへ積まれた保存（例: 中止の終了保存）が捨てられ、再試行しても終了保存が行われず、保存先に進行中が残って次の開始が conflict になる。
失敗中に積まれた保存を順番どおりに残し、再試行では順にやり直し、「保存せずに続ける」でも順に画面へ反映する（`controller.test.ts`「保存の失敗中に積まれた保存…」2 件。修正前に失敗）。

検証（修正後）: verify 64 files / 1,398 tests 合格・build 成功、caller / a11y-audit / simulation の E2E 134 件合格、全 E2E 330 / 332（失敗 2 件は既存の `ux-audit.spec.ts:65` の desktop / mobile）。

### 監査 3 / 3

（記入予定）
