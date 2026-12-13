# INTEGRATION.md — League Order との連携

01 Arrangement Support（以下 01AS）は、戦術データと評価ロジックの**唯一の管理元**です。
League Order（以下 LO）は 01AS の公開版を iframe で読み込んで使い、戦術データや評価ロジックを複製しません。
01AS の本番が更新されると、LO を再ビルド・再デプロイしなくても、LO 側に反映されます
（ただし Service Worker の更新タイミングに従います。§6 を参照）。

| 連携 | 01AS 側 | LO 側 |
| --- | --- | --- |
| Phase 1: アレンジ練習 | アプリ本体（`index.html`）。埋め込まれているとき（`window.self !== window.top`）は画面の切り替えを履歴に積まない（`replaceState`）。タブの履歴は親と共有なので、積むと親の「戻る」が見えない iframe の中で消費されるため | 「アレンジ練習」画面が iframe で開く。「戻る」で開く前の LO の画面へ戻る |
| Phase 2/3: 試合履歴の評価 | 連携エンジン `engine.html`（画面なし） | 試合の Leg 履歴を開いたときだけ、隠れた iframe で読み込む |

---

## 1. 連携エンジン（`engine.html`）

- 入口: `src/integration/engineMain.ts`。アプリ本体とは別のエントリで、画面も Service Worker の登録も持たない。
- `src/integration/protocol.ts` … メッセージの形と検証（純粋関数）
- `src/integration/evaluateRounds.ts` … 既存エンジンの公開 API だけで評価を組み立てる
- `src/integration/host.ts` … postMessage の送受信とオリジン・送信元の検証
- 日本語の文言は `src/data/integrationTexts.ts` と既存の `src/data/explanations.ts`

### 評価に使う既存 API（戦術の順位・重み・基準ルートは変えない）

| 評価内容 | 使う API |
| --- | --- |
| ラウンド開始時の推奨アレンジ | `suggestFor(start, 3)` の第 1 案（CHECKOUT / SETUP / NEXT VISIT） |
| 残した数字の質・理由 | `evaluateLeave` / `leaveTierOf` / `renderSetupReason` |
| 次のビジットで何を要求される残りか | `nextVisitLeaveProfileOf` |
| テンパイ・ボギー・チェックアウト機会 | `isCheckoutable` / `isBogey` / `minDartsToCheckout` |
| 到達可能だった残し方 | `suggestFor` の `setupRoutes` / `nextVisitProposals`（上位 3 件・同じ残りは 1 件） |
| テンパイを作る得点が届いたか | `canReachTenpai(start, 3)` |

### SIMULATION のレビューとの違い（最重要）

`engine/simulation/review.ts` は**狙い（INTENDED TARGET）**を評価します。試合記録（n01）は
ラウンドの得点・残り・本数しか持たないため、連携エンジンは review を呼ばず、狙い・着弾座標・乱数を作りません。
返すのは「残った数字」と「結果」の事実だけで、GOOD DECISION・判断ミスの件数・判断精度は返しません。
テンパイを作る得点が届いたのにテンパイ以外が残ったときも、「判断によるものか着弾によるものかは区別できない」と添えます。

---

## 2. プロトコル v1

すべてのメッセージに `protocol: "oas-engine"` と `version`（数値）が付きます。

### 親（LO）→ エンジン

```jsonc
// 準備完了の問い合わせ（エンジンは ready を返す）
{ "protocol": "oas-engine", "version": 1, "type": "ping" }

// 基準ルート表の要求（観戦画面のアガリ候補。エンジンは standard-routes を返す）
{ "protocol": "oas-engine", "version": 1, "type": "standard-routes", "requestId": "…" }

// 評価の要求
{
  "protocol": "oas-engine", "version": 1, "type": "evaluate-rounds",
  "requestId": "…",                       // 1〜64 文字。内容のハッシュにすると重複を抑えられる
  "rules": { "out": "double", "bull": "separate" },  // v1 はこれ以外を受け付けない
  "rounds": [                             // 最大 600 件
    { "id": "0:1:3", "start": 301, "scored": 140, "left": 161, "darts": 3, "finished": false }
  ]
}
```

ラウンドは数値と ID だけです。選手名・チーム名・大会 ID などは**送らない**でください
（エンジンは受け取っても使わず、評価へ渡しません）。

### エンジン → 親

```jsonc
{ "type": "ready",  "engine": { "name": "01ArrangementSupport", "appVersion": "v1.8.0", "commit": "<sha>", "protocolVersion": 1 }, "supportedVersions": [1] }
{ "type": "result", "requestId": "…", "engine": { … }, "rounds": [ RoundResultV1, … ] }
{ "type": "standard-routes", "requestId": "…", "engine": { … }, "table": StandardRouteTableV1 }
{ "type": "error",  "requestId": "…" | null, "code": "INVALID_MESSAGE" | "UNSUPPORTED_VERSION" | "UNSUPPORTED_RULES" | "TOO_MANY_ROUNDS" | "INTERNAL", "message": "…", "supportedVersions": [1] }
```

`RoundResultV1`（型は `evaluateRounds.ts`）:

| 項目 | 内容 |
| --- | --- |
| `status` | `evaluated` / `not-evaluated` |
| `reason` | 評価しない理由: `INCONSISTENT`（記録がルール上ありえない）、`ZERO_SCORE`（0 点。BUST と無得点を区別できない）、`OUT_OF_RANGE`（351 以上から） |
| `start` | 開始の残り・帯（`checkout` / `bogey` / `setup` / `above-range`）・チェックアウト機会・最少本数・アプリの第 1 案 |
| `outcome` | 上がったか・残り・テンパイ・ボギー・残りの段階（`tier` と、TRAINING の結果画面と同じ短いラベル `tierJa`）・次のビジットの要求・基準ルート・理由（日本語） |
| `alternatives` | 3 本で届いた残し方（Bogey と SETUP 帯からの開始だけ。`tierJa` 付き） |
| `improvementJa` | テンパイを作る得点が届いたのにテンパイ以外が残ったときの注記 |

`StandardRouteTableV1`（型は `standardRouteTable.ts`）: `three`＝残り 3 本の 2〜170 の基準ルート（Bogey は無い）と、
CHECKOUT ランキングで基準ルートの次の案 `second`（推奨度 S・A のときだけ）。`two`＝残り 2 本で基準ルートが変わる 51〜70。
LO の同梱の表（`scripts/import-standard-routes.ts`）も同じ関数で作るため、表を作る規則は 01AS にだけある。

### 記録の検証（`INCONSISTENT`）

次のどれかに当たるラウンドは評価しません: 開始が 2 未満 / 3 本で取れない得点（163・166・169・172・173・175・176・178・179、181 以上）/
`start - scored ≠ left` / 上がりなのに残りが 0 でない、またはその本数で上がれない残りから / 上がり以外で 3 本未満、または残りが 0・1。

---

## 3. セキュリティ

- エンジンは `event.source === window.parent` かつ `event.origin` が許可リストに**完全一致**するメッセージだけを処理する。
- 送信は常に宛先オリジンを指定する（`'*'` は使わない）。起動時の `ready` も許可リストの各オリジン宛てに送り、
  実際の親と一致したものだけが届く。
- 許可リスト: 本番 `https://chihirohashimotoac-coder.github.io`（LO の本番と同じオリジン）は常に許可。
  ローカルの連携確認などで足すときは、ビルド時に `OAS_EMBED_PARENT_ORIGINS`（カンマ区切り、オリジンそのもの）を渡す。
  オリジンでない値（パス付き・ワイルドカード）はビルドを止める。
- 同じ `requestId` の再送には、計算し直さず前回の応答を返す（最新 50 件）。同じ記録のラウンドは計算結果を再利用する。

---

## 4. 互換性の方針

- **v1 のメッセージの形は変えない**。項目の追加は後方互換（LO は知らない項目を無視する）。
- 意味の変わる変更は v2 として追加し、v1 も当面受け付ける（`supportedVersions` で告知する）。
- LO は未対応の版・エラー・タイムアウトを受け取っても、評価を「利用できません」と表示するだけで、試合履歴などの既存機能は止めない。
- 01AS を**先に**リリースする（LO が古いままでも、エンジンが増えるだけで既存機能は変わらない）。

---

## 5. マージ順序・依存関係・ロールバック

1. **01AS の PR を先にマージ**する（`engine.html` の追加。アプリ本体の動作は変わらない）。
   本番デプロイ後、`https://chihirohashimotoac-coder.github.io/01ArrangementSupport/engine.html` が配信されることを確認する。
2. **LO の PR をマージ**する（アレンジ練習・試合履歴の評価）。LO は 01AS の `engine.html` に依存する。
   1 より先に LO を出すと、評価は「評価エンジンを利用できません」と表示される（既存機能は動く）。

ロールバック:

- LO だけ戻す: LO の PR を revert。01AS 側は使われないエンジンが残るだけで害はない。
- 01AS だけ戻す: 01AS の PR を revert。LO の評価は「利用できません」になり、アレンジ練習（アプリ本体の iframe）は動き続ける。
- 評価結果に問題があるときは 01AS を修正・デプロイすれば、LO を再デプロイせずに直る（§6 の更新タイミングに従う）。

---

## 6. Service Worker と更新のタイミング

01AS の Service Worker は `registerType: 'prompt'`（更新は利用者が「更新」を押したときだけ）です。

- `engine.html` は precache から返す（`navigateFallbackDenylist` でアプリ本体へ差し替えない）。
- **この版より前の Service Worker が入っている端末**では、新しい Service Worker が有効になるまで、
  `engine.html` の要求に古い `index.html`（アプリ本体）が返り、LO の評価は「準備できません」（タイムアウト）になる。
  01AS を開いて「更新」を押すか、01AS のタブをすべて閉じて開き直すと解消する。LO はこの案内を表示する。
- 以後の 01AS の更新も、利用者が 01AS の更新を適用した時点で LO の評価に反映される。
  評価には `engine.appVersion` / `engine.commit` が付き、LO の画面で使ったエンジンの版を確認できる。

---

## 7. プレビューでの確認

- 01AS の PR プレビュー（Vercel）は Vercel Authentication で保護されており（`X-Frame-Options: DENY`）、
  ログインしていないブラウザ・他のサイトの iframe からは開けない。
- そのため連携の確認は、本番と同じ「同一オリジン・パス違い」の構成をローカルで再現して行う
  （両方をビルドし、1 つの静的サーバーで `/01ArrangementSupport/` と `/League-Order/` を配信する。手順は LO の `docs/ARRANGE_INTEGRATION.md`）。
