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
| unit test | 62 files / 1,377 tests 合格（`a1a82e6`） |
| e2e | caller / a11y-audit / simulation の 134 件合格（`a1a82e6` のビルド）。全件は `540d760` で 331 / 332（失敗は既存の `ux-audit.spec.ts:65`。origin/main のビルドでも同じ 785.9px で失敗することを再測定） |
| GitHub CI | `540d760`: lint / typecheck / test / build / e2e 成功 |
| Ponytail レビュー | 指摘 3 件（確定の保存中の中断が消える・破棄失敗時の例外・枠のフォーカス）をすべて修正。1 件目は再現テストを追加し、修正前に失敗することを確認 |

## 4. Codex 独立監査（P2、上限 3 回）

（記入予定）
