# TEST_STRATEGY.md — テスト方針

## 1. 層ごとの責任

| 層 | テスト | 何を守るか |
| --- | --- | --- |
| `domain/` | ユニット | Double Out のルール（Bust・Bogey・合法性） |
| `data/` | ユニット | 一次資料との一致、データ破損の検知 |
| `engine/` | ユニット + 回帰 | 探索の網羅性、評価の一貫性、資料ケースの再現 |
| `components/`, `pages/` | Testing Library | 画面が engine の結果を正しく見せるか |
| アプリ全体 | Playwright | 起動・入力・リカバリー・Undo・Bust・保存・PWA |

## 2. 必ず守るユニットテスト

### CHECKOUT

- ルートの合計が LEFT と一致する（2〜170 × 1〜3 本の全ルート）
- 最終ダートが Double または BULL である（全ルート）
- ダート数が使える本数以下である（全ルート）
- 存在しないセグメント（MISS）を含まない（全ルート）
- Bust するルート（途中で 1 残し・マイナス）を返さない（全ルート）
- Bogey を正しく判定する（計算結果が `data/bogeyNumbers.ts` と一致）

### 固定ケース

`41 / 43 / 46 / 50 / 61 / 99 / 103 / 122 / 160 / 161 / 164 / 167 / 170`
について、基準ルートが存在し、第 1 候補として並ぶこと。

### RECOVERY TRAINING

- RECOVERY の全出題候補について、実投後の残り点・残り本数を独立に再計算する
- 各候補に残り本数以内の合法な Double Out route があり、合計・最終 Double / BULL・
  途中の Bust なしを確認する
- 出題時に保持した正答を実際の TRAINING grader へ渡し、grade・reason・better route が
  得られることを確認する
- `161 → T20 狙い → S20 → 141 / 2 本` を候補に含めず、141 を 2 本で上がれると判定しない
- MISS / Single / Double / Triple / S-BULL / BULL の実投と、Bust・1 残り・
  Single / Triple による 0・D1 finish・BULL finish の境界を固定テストする
- RECOVERY 2,000 問と MIXED 2,000 問を決定的に生成し、解なし・NaN・undefined・
  grader 不一致が 0 件であることを通常の unit suite で確認する
  （10 万問規模は `npm run audit:training` へ分離。§4-1 参照）
- MIXED は空の種別 pool を乱数で選ばず、利用可能な種別だけから要求数を生成する

### SETUP TRAINING（v1.3）

- `226 - 20 - 20 = 186` の算術、`S20 → 166`（ノーテン）、`S19 → 167`（上がれる）
- `302 → S20 → 162`（ノーテン）、`302 → S18 → 164`、`305 → S18 → 167`、`308 → S18 → 170`
- 302〜309 の 8 件すべてで推奨の 3 投目と残りが資料と一致する
- 推奨以外の成立回答（`226 / 186 → S16 → 170`）も `learningCorrect` になる
- 3 投フルで 170 超え・Bogey を残した回答は `ruleValid = true` / `learningCorrect = false`
- ラスト 1 投の調整を**現在残りを主語に**固定する
  （182 → S18 → 164 / 183 → S19 → 164 / 185 → S18 → 167 /
  186 → S19 → 167 / 188 → S18 → 170 / 189 → S19 → 170、
  いずれも S20 では 162 / 163 / 165 / 166 / 168 / 169 のノーテンになること）
- 184 → S20 → 164、187 → S20 → 167 は無理にずらさせないこと
- 302〜309 と現在残り 182〜189 の対応が一致すること
- 同じ現在残りが複数の context から出題でき、学習タグが共通であること
- 1 投調整の全候補で、推奨解答が「次のラウンドで上がれる残り」を作る
- 9 つの教育カテゴリすべてに候補が存在する

### feedback（v1.3）

- すべての不成立理由（EMPTY / TOO_MANY_DARTS / BUST / NOT_DOUBLE_FINISH /
  TOTAL_MISMATCH / NOT_FINISHED / LEAVES_BOGEY / LEAVE_ABOVE_CHECKOUT_RANGE）で
  推奨解答が空にならない
- CHECKOUT 103 の推奨は `T19 → S6 → D20`
- SETUP 226 の悪い回答に対し、番号 19（T19 → 129 / S19 → 167）と理由を返す
- RECOVERY の不成立回答に対し、現在の残り・本数で成立するルートを返す

### 出題 sampler（v1.3）

- 10 問 / 30 問の quota（SETUP は 8/2・24/6 の形式比、カテゴリ quota、難易度 quota）
- MIXED の種別 quota（4/3/3・10/10/10）と、同じ種別が 3 連続しないこと
- 同じ seed からは同じ並びになること
- anti-repeat（同じ問題は直近 5 問、同じ状況は直近 3 問）
- reviewWeakFirst で、間違えた問題そのものがカテゴリ一致の別問題より先に出ること
- reviewWeakFirst でも同じ問題を連打しないこと
- reviewWeakFirst を有効にしても SETUP の 8/2・24/6 と A〜I の quota が崩れないこと
  （full のみ / adjustment のみ / 複数 weak のそれぞれで確認する）
- 出題順の制約（HARD 3 連続なし・1 問目 EASY か MEDIUM・最後の 2 問のどちらかが HARD）を
  **実際に選ばれた `question.difficulty`** で確認すること。独立監査で再現した
  MIXED seed 1 / seed 703 を固定ケースとして持つこと
- 狭い出題範囲（SETUP 171〜182）でも 3 投フルの比率を保つこと
- 候補が 1 件しかない設定でも無限ループしないこと
- 無限モードの chunk 境界で直近履歴を引き継ぐこと
- 1 問目は HARD にせず、最後の 2 問のどちらかは HARD

### 学習履歴の移行（v1.3）

- V1 CHECKOUT / RECOVERY / SETUP の移行（上がれる残り・Bogey・170 超え）
- V1 と V2 が混ざった履歴
- 再評価できない記録を正答率へ混ぜず、`migrationSkippedCount` として数えること
- null / `{}` / 不正な grade / 不正な kind / elapsed 欠落 / 未知の version /
  壊れた JSON でも crash しないこと
- 500 件の上限
- 復習対象が SETUP の文脈（problemKey・カテゴリ・開始残り）を保つこと

### Excel 検算（123 件）

`starting LEFT` / `route score total` / `final dart` / `Double Out` /
`specified finishing double` / `segment validity` をアプリ側でも再計算。
Excel の「OK」は信用しません。さらに「—（不成立）」が本当に不成立であることを総当たりで確認します。

## 3. 回帰テスト（添付資料由来）

### 122

- 基準ルートは `T18 → S18 → BULL`
- `T18` を狙って `S18` に落ちると **104**。残り 2 本でチェックアウト可能（`T18 → BULL`）
- `T20` を狙って `S20` に落ちると **102**。残り 2 本ではチェックアウト不能
- この差が `SINGLE_MISS_SAFE` / `SINGLE_MISS_LOSES_CHECKOUT` として理由コードに現れる
- T20 始動は `SAFER_START_EXISTS` が付き、**C ランク**になる

### SETUP の基本範囲と TRAINING の一致（承認待ち / `docs/SETUP_THEORY.md` §12）

- `scoringPlan.test.ts`: 229 状態すべてで、1 投ごとの選び方・途中の S 落ち後の再提案・テンパイ到達を、
  エンジンの補助関数を使わない照合用の計算と比べる。範囲の外の順位が変わらないことも確かめる
- `setupTrainingAgreement.test.ts`: 1 投調整 1,318 件と 1 投目 14 件で、番号 1〜20 の全回答（26,640 件）を照合用の計算と比べ、
  SETUP のおすすめを答えれば正解になること（番号で答えても正解にできない 34 件を除く。`docs/TRAINING_DESIGN.md`）、
  模範解答と別解が正解であることを確かめる
- `e2e/setup-training-agreement.spec.ts`: 画面で SETUP のおすすめを読み、TRAINING で答えて全問正解・正答率・履歴を確かめる

### SETUP 302〜309

3 投目の調整（`302 → 18 → 164`、`305 → 18 → 167`、`308 → 18 → 170` ほか計 8 件）と同じナンバーのトリプルが、
**残り 1 本の選択で**最上位に来ること。資料の残しは、シングルに落ちたときの残りと一致すること。
`302` で 3 投目を 20 にすると 162 のノーテンになり、C ランクになること。

3 本フルの組み立ては、これとは別の観点で見る（v1.3.7 / APPROVALS A-18）。
検証するのは **1 投目に何を狙うか**であって、完成ルートの固定ではない。

- 299 / 302 / 303 / 305 / 306 / 308 / 309 の第一ターゲットが
  `S18` / `S19` ではなく、18 / 19 系の**得点用トリプル**であること
- その第一ターゲットが同ナンバーのシングルへ落ちても、テンパイ経路が残ること
- 実着弾のあとは、その残り点・残り本数から計算し直すこと
  （299 → S19 なら 280 / 2 本 → `T20 → T20` → 160 残し）
- T20 が安全な 300 / 301 / 304 / 307 は、T18 / T19 へ振り替えないこと
- 通常 SETUP の第一ターゲットが、TRAINING / FIRST DART の推奨と一致すること

### 戦術 v2（2026-11-01 オーナー承認 / `docs/APPROVALS.md` A-27〜A-33）

| 内容 | テスト |
| --- | --- |
| BULL → S-BULL の外れ、ダブル→ダブルを代替に数えない、MY ROUTE の選び方、残り 2 本の 51〜70、C には必ず否定理由、外れてちょうど 0 | `src/engine/ranking/tacticsV2.test.ts` |
| SETUP の最後の 1 投の縦ズレ（+40）と同点の並び（302 / 303 / 306 / 309 / 312 / 320 / 330 / 192 / 195 / 200） | `src/engine/setup/setupV2.test.ts` |
| 計画の継続（監査の CHECKOUT 13 状態、SETUP の例、2〜350 × 2〜3 本の全件） | `src/engine/recovery/visitPlan.test.ts`、`src/App.test.tsx` |
| TRAINING の基準と同等の別解（263 件 / 41 状態） | `src/engine/training/peer.test.ts` |
| 着弾モデル v3（1〜9 投目と後半の σ、全組み合わせで有限・0 以上、単調性、届かない Average の扱い） | `src/engine/simulation/accuracy.test.ts`、`src/App.simulation.test.tsx` |

試算（`scripts/lib/tacticsV2Trial.ts`）と実装後のエンジンの一致は `npm run audit:tactics-v2` で照合する
（CHECKOUT は全ルートの並び・推奨度・スコア・理由コード、SETUP は 540 状態の上位 5 件の件数・並び・スコア）。

### S-BULL 231〜235 / 271〜275

10 件すべてで、ルートが Bust せず、合計・残り・テンパイ成立が資料の記載と一致すること。

### 340 点台 / TON トラップ

資料 (3) の 10 件と資料 (4) の 7 件が、計算結果と全件一致すること。
さらに、計算で求めた TON トラップの全件が資料の 7 件と過不足なく一致すること。

### 動画ケース（アレンジディスカッション#1）

添付資料ではなく討論動画を照合した Golden test。**挙動を動画へ寄せるためのものではなく、
既存の一般ルールが動画の判断と同じ結果を出していることを固定する**ためのもの。

- 303 / 271 / 268 / 231〜235 / 233 … `src/engine/setup/setup.test.ts`
- 121 / 101 / 61 … `src/engine/ranking/checkoutRanking.test.ts`
- 121 の実着弾分岐と 84・58 の残し … `src/engine/recovery/recovery.test.ts`
- 121 の OTHER ROUTE 追従 … `src/App.test.tsx` / `e2e/app.spec.ts`

61 / 2 本の基準ルート（`T15 → D8`）は動画と競合するが**変更しない**。
経緯・FACT / STRATEGY / PREFERENCE の切り分け・test ID の対応表は
`docs/VIDEO_ARRANGEMENT_DISCUSSION_01.md` を参照。

## 3-1. 大量統計監査（`npm run audit:training`）

10 万問規模の監査は通常の unit test に埋め込まない。
`npm run test` は高速な決定論的回帰として保ち、統計監査は専用スクリプトで回す。

各モード 10 万問（30 問 × 3,334 セッション）で次を report する。

Generated / Unique / 直前と同じ問題 / 直近 5 問以内の重複 / 直近 3 問以内の同じ状況 /
同じ問題の最大連続 / 難易度分布 / カテゴリ分布 / 種別分布 / 形式分布 /
不正な出題 / grader 不一致 / NaN / undefined / 条件を緩めた回数 /
SETUP の adjustment・full 比 / ノーテン回避問題数 / 推奨残りの 160・161・164・167・170・その他 /
trivial 率 / RECOVERY の解なし・grader 不一致 / MIXED の同一種別の最大連続。

hard acceptance（満たさなければ exit 1）:

```
直前とまったく同じ問題            : 0
直近 5 問以内の同じ problemKey     : 0
同じ問題の最大連続                : 1
MIXED の同一種別の最大連続        : 2
RECOVERY の解なし / grader 不一致 : 0
NaN / undefined                   : 0
復習対象が 1 件でも 直前と同じ 0・3 連続 0

HARD 3 連続セッション              : 0
1 問目が HARD のセッション          : 0
末尾 2 問に HARD 無しセッション      : 0
SETUP の形式 quota 違反            : 0
SETUP のカテゴリ quota 違反         : 0
狭い出題範囲の形式 quota 違反       : 0
復習有効時の形式 / カテゴリ quota 違反 : 0
復習有効時の苦手問題の露出          : 復習なしより増える
trivial 上限超過                   : 0
1 投上がり上限超過                  : 0
```

出題順は 10 問セッション × 10,000 seeds × 4 モードの専用スイープでも確認する
（通常の session size は 30 問なので、10 問固有の端点ルールを踏まないため）。

狭い出題範囲も専用スイープで確認する（独立監査 F-006 / F-008）。
171〜182 は 3 投フル候補 12 件がすべて同じカテゴリ・すべて HARD なので
「1 問目は HARD にしない」と 80/20 が衝突し、
正規化後のカテゴリ枠には候補が 1 件しかないものがあるので
カテゴリ quota と anti-repeat も衝突する。
どちらも候補不足ではない（1 投調整 120 件 / 3 投フル 12 件）ので、
**同時に満たすこと**を hard acceptance にする。

```
狭い出題範囲（171〜182 / 302〜309、10 問・30 問、復習 on / off）
  出題数（generated）           : 期待どおり
  SETUP の形式 quota 違反       : 0
  出題順の違反                  : 0
  直近 5 問の同じ problemKey    : 0（セッション単位・問題単位の両方）
  直近 3 問の同じ状況           : 0（同上）
  直前とまったく同じ問題        : 0
  trivial 上限超過              : 0
  同じ seed から別の並び        : 0
```

狭い範囲でカテゴリ枠に候補が足りないときは、**同じ問題を早く出し直すのではなく**
形式を保ったまま別カテゴリへ決定論的に広げる（`quotaNormalizedCount` に出る）。
default の出題範囲ではカテゴリ quota を崩さないことを、別途 hard acceptance にしている。

MIXED 30 問 + 復習も専用スイープで確認する（独立監査 F-010）。
200 seeds の復習監査では、発生率 0.4% の構成崩れを安定して検出できなかった。

```
MIXED 30 問 + 復習（reviewTargets = [122, 302]、1,000〜10,000 seeds）
  出題数（generated）           : 期待どおり
  SETUP カテゴリ quota 違反     : 0（セッション単位・件数単位の両方）
  SETUP 形式 quota 違反         : 0
  出題順の違反                  : 0
  種別 quota 違反 / 同一種別 3 連続 : 0
  直近 5 問 / 直近 3 問 / 直前と同じ : 0
  trivial 上限 / 1 投上がり上限  : 0
  復習枠が 0 のセッション        : 0
  苦手問題の露出                : 復習なしより増える
  同じ seed から別の並び        : 0
```

RECOVERY の EASY（1 本で上がれる）は定義上 trivial なので、難易度 quota が
trivial 上限を圧迫する。希望難易度が出題順の制約で使えないときに
**quota を使い切った難易度を選び直さない**（`DifficultyConstraint` の budget 段階）ことで、
難易度 quota と trivial 上限の両方を厳密に満たす。

SETUP の推奨残りが 160 になる割合は **hard failure にせず WARNING + 原因分析**とする
（`docs/TRAINING_DESIGN.md` §9）。

## 3-2. SIMULATION の散布モデル監査（`npm run audit:simulation`）

SIMULATION の着弾モデルは乱数を伴うので、通常の unit test には
**高速な代表ケースだけ**を置き（`src/engine/simulation/accuracy.test.ts`）、
大量試行の監査はこのコマンドへ分離する。CI では unit test のあとに実行する。

監査する項目:

- 精度一定で投げ切ったときの実測 PPR と `SIGMA_ANCHORS` の差（±5 以内）
- **実際の設定の組み合わせ（First9 / Average）で投げたとき**、First9 と Average の両方が設定に近いこと（±5 以内。
  届かない Average は届く上限と比べる）。着弾モデル v3 / A-33。First9 60 / Average 60、55 / 60 のように後半が良い設定も含む
- 最大ブレ・ブレ方向を変えても実測 PPR が大きく動かないこと（±7 以内）
- PPR が高いほど散布が小さくなること
- 縦ブレで σY が、横ブレで σX が大きくなること
- 最大ブレを上げると外れ値と OUT BOARD が増えること
- Average 167 は 100% 狙い通り、166 は着弾がばらつくこと
- BULL / ダブルが座標から自然に判定されること

`npm run audit:simulation -- --solve` は、PPR → σ のアンカー表そのものを
二分探索で作り直す（`src/engine/simulation/accuracy.ts` の `SIGMA_ANCHORS` / `FIRST9_SIGMA_ANCHORS` /
`LATE_SIGMA_TABLE`。約 6 分）。

**得点判定と表示位置が必ず一致すること**は乱数に依存しないので、
通常の unit test 側（`boardGeometry.test.ts`・2 万点の無作為着弾）で担保する。

## 4. 性能テスト

- SETUP の 171〜350 全件探索が、表の構築を含めて 1 秒以内
- 2 回目以降はキャッシュが効く（50 回で 50ms 以内）

## 5. E2E（Playwright / mobile + desktop の 2 プロジェクト）

アプリ起動 / CHECKOUT 103 表示 / STANDARD 表示 / ルート理由の開閉 / すべて表示 /
リカバリー / Undo / Bust / SETUP / TON 警告 / TRAINING 回答 / 回答確定 /
TRAINING SETUP の 1 投調整（開始残り・ここまでの結果・現在の残り・残り 1 投の表示、
自動確定しないこと、Undo、悪い回答への feedback と推奨解答）/
CHECKOUT・RECOVERY の不成立回答への推奨解答 / MIXED 10 問完走 / 無限モードの継続 /
履歴 V2 と legacy 移行 /
学習履歴保存 / reload 後の復元 / MY ROUTE の永続化 /
PWA（manifest・Service Worker・SPA フォールバック・オフライン表示）/
アクセシビリティ（aria-label・キーボード操作）/ Safe Area（通常ブラウザで余白が変わらないこと）/
「戻る」での画面の戻り・再読み込み後の TRAINING / SIMULATION の再開 /
TRAINING を 360 × 780 の 1 画面で回せること（問題・盤面・回答欄、回答後と次の問題の自動移動）/
実戦入力を開いたときの移動と、入力中の NEXT の画面下固定 / 範囲外の残り点の案内 / ホームの残り点入力
（`e2e/ux-audit.spec.ts`。2026-11-01 監査フェーズ 3）

## 6. テストを書くときの注意

**全件走査で 1 件ごとに `expect` を呼ばないこと。** 数十万回の呼び出しになり、
vitest の既定タイムアウト（5 秒）を超えます。違反を配列へ集め、最後に 1 回だけ
`expect(violations).toEqual([])` してください。失敗時に何件どこで落ちたかも分かります。

## 7. 現在の規模

- ユニット / コンポーネント: **41 ファイル / 1172 テスト**
- E2E: **135 テスト × 2 プロジェクト = 270**
- 統計監査: `npm run audit:training`（各モード 10 万問、約 25 秒）
- 統計監査: `npm run audit:simulation`（501 を数千ゲーム＋散布 20 万点、約 12 秒）
- 差分照合: `npm run audit:tactics-v2`（試算と実装後のエンジンの全件照合、約 2 分）
