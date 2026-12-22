/**
 * R04（エンジン）/ R05 / R14（エンジン）: 決定性・直列化・試合進行・長い Leg。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRandom } from '../training/random';
import { clearCandidateCache } from './aimPolicy';
import {
  createMatch,
  drawLegFactor,
  finishVisit,
  legsToWin,
  playVisit,
  restoreMatch,
  serializeMatch,
  startNextLeg,
  startVisit,
  throwNextDart,
  CALLER_MODEL_ID,
  type BestOf,
  type CallerMatchState,
  type CallerVisit,
} from './match';
import { deriveSeed, streamFrom } from './rng';
import { CALLER_PRESETS } from './ability';

const SIGMA = { firstSigma: 16, lateSigma: 18 };
/** 製品と同じ（校正表の σ）。復元は製品の試合だけが対象。 */
const MID = { first9: 70, average: 60 };
const productSolo = (seed: number) => createMatch({ players: [{ ability: MID }], bestOf: 1 }, seed);
const productDual = (seed: number, bestOf: BestOf = 3) => createMatch({ players: [{ ability: MID }, { ability: { first9: 45, average: 39 } }], bestOf }, seed);
const solo = (seed: number) => createMatch({ players: [{ ability: { first9: 70, average: 60 }, baseSigma: SIGMA }], bestOf: 1 }, seed);
const dual = (seed: number, bestOf: BestOf = 3) =>
  createMatch(
    { players: [{ ability: { first9: 70, average: 60 }, baseSigma: SIGMA }, { ability: { first9: 70, average: 60 }, baseSigma: SIGMA }], bestOf },
    seed,
  );

function playAll(state: CallerMatchState): { state: CallerMatchState; visits: CallerVisit[]; legStarts: CallerMatchState[] } {
  const visits: CallerVisit[] = [];
  const legStarts = [state];
  let s = state;
  for (;;) {
    while (s.status === 'in-leg') {
      const r = playVisit(s);
      s = r.state;
      visits.push(r.visit);
    }
    if (s.status === 'match-complete') return { state: s, visits, legStarts };
    s = startNextLeg(s);
    legStarts.push(s);
  }
}

describe('R04 決定性と直列化（エンジン）', () => {
  it('乱数ストリームは既存の mulberry32 と同じ数列で、状態から続きを作れる', () => {
    for (const seed of [0, 1, 20261219, 0xffffffff]) {
      const a = streamFrom(seed);
      const b = createRandom(seed);
      for (let i = 0; i < 200; i += 1) expect(a.next()).toBe(b.next());
      const resumed = streamFrom(a.state);
      expect(resumed.next()).toBe(b.next());
    }
    expect(deriveSeed(1, 2)).not.toBe(deriveSeed(1, 3));
  });

  it('同じ seed・同じ設定なら全投・着弾座標・勝敗・記録が一致する', () => {
    const a = playAll(dual(987654));
    const b = playAll(dual(987654));
    expect(JSON.stringify(a.visits)).toBe(JSON.stringify(b.visits));
    expect(serializeMatch(a.state)).toBe(serializeMatch(b.state));
    const c = playAll(dual(987655));
    expect(JSON.stringify(c.visits)).not.toBe(JSON.stringify(a.visits));
  });

  it('ビジットの途中で直列化・復元しても、中断しなかった場合と同じ結果になる', () => {
    let s = productSolo(4242);
    for (let i = 0; i < 5; i += 1) s = playVisit(s).state;
    const straight = playVisit(s).visit;
    let mid = throwNextDart(startVisit(s));
    const restored = restoreMatch(JSON.parse(serializeMatch(mid)));
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    mid = restored.state;
    while (mid.current!.finished === null) mid = throwNextDart(mid);
    expect(JSON.stringify(finishVisit(mid).visit)).toBe(JSON.stringify(straight));
  });

  it('候補キャッシュの有無で結果は変わらない', () => {
    clearCandidateCache();
    const cold = playAll(solo(31337));
    const warm = playAll(solo(31337));
    expect(JSON.stringify(cold.visits)).toBe(JSON.stringify(warm.visits));
  });

  it('製品の手順のどの時点で保存しても、そのまま復元できる（Leg の終了・試合の終了を含む）', () => {
    let s = productDual(2468, 3);
    let steps = 0;
    const failures: string[] = [];
    for (;;) {
      // 全段階を試すと遅いので、7 段おきと Leg / 試合の区切りで照合する。
      if (steps % 7 === 0 || s.status !== 'in-leg') {
        const r = restoreMatch(JSON.parse(serializeMatch(s)));
        if (!r.ok || serializeMatch(r.state) !== serializeMatch(s)) failures.push(`step ${steps} ${s.status}`);
      }
      if (s.status === 'match-complete') break;
      s = s.status === 'leg-complete' ? startNextLeg(s) : s.current === null ? startVisit(s) : s.current.finished === null ? throwNextDart(s) : finishVisit(s).state;
      steps += 1;
    }
    expect(failures).toEqual([]);
    expect(s.leg).toBeGreaterThanOrEqual(2);
  });

  it('実力別プリセットをそのまま渡して始めた試合も復元できる（id・名称は試合状態に入れない。監査 P1-3 Major 1）', () => {
    const failures = CALLER_PRESETS.filter((preset) => {
      const s = throwNextDart(startVisit(createMatch({ players: [{ ability: preset }, { ability: preset }], bestOf: 3 }, 7)));
      const r = restoreMatch(JSON.parse(serializeMatch(s)));
      return !r.ok || Object.keys(s.players[0].ability).join() !== 'first9,average';
    });
    expect(failures.map((p) => p.id)).toEqual([]);
  });

  it('知らない版・モデルの違い・壊れた値は復元エラー（作り直さない）', () => {
    const raw = JSON.parse(serializeMatch(productSolo(1)));
    expect(restoreMatch({ ...raw, schemaVersion: 99 })).toEqual({ ok: false, error: 'UNKNOWN_SCHEMA' });
    expect(restoreMatch({ ...raw, modelVersion: 'other' })).toEqual({ ok: false, error: 'MODEL_MISMATCH' });
    // 評価前の版（監査 P1-2 Major 3: f2509eb の保存は 'caller-model-1' だけを持つ）は、いまのモデルで再開しない
    expect(restoreMatch({ ...raw, modelVersion: 'caller-model-1' })).toEqual({ ok: false, error: 'MODEL_MISMATCH' });
    expect(raw.modelVersion).toBe(CALLER_MODEL_ID);
    expect(CALLER_MODEL_ID).toMatch(/^caller-model-1#[0-9a-f]{64}#[0-9a-f]{64}$/);
    // 依存モジュールのハッシュを含まない ID（e11e0f0 までの形）も、いまのモデルでは再開しない（監査 P1-3 Major 3）
    expect(restoreMatch({ ...raw, modelVersion: CALLER_MODEL_ID.split('#').slice(0, 2).join('#') })).toEqual({ ok: false, error: 'MODEL_MISMATCH' });
    const broken = structuredClone(raw);
    broken.players[0].rng.aim = -1;
    expect(restoreMatch(broken)).toEqual({ ok: false, error: 'CORRUPT' });
    // 途中のビジット・手番・勝ち数が壊れていれば、続きを投げる前に止める
    const mid = JSON.parse(serializeMatch(throwNextDart(startVisit(productSolo(1)))));
    expect(restoreMatch(mid).ok).toBe(true);
    for (const bad of [{ ...mid, current: {} }, { ...mid, current: { ...mid.current, darts: 'x' } }, { ...mid, turn: 1 }, { ...mid, legWins: [] }]) {
      expect(restoreMatch(bad)).toEqual({ ok: false, error: 'CORRUPT' });
    }
    // 0 投のまま上がった・保存された投とルールが合わない途中ビジットは拒否（監査 P1-1 Major 1）
    const opened = JSON.parse(serializeMatch(startVisit(productSolo(1))));
    expect(restoreMatch(opened).ok).toBe(true);
    expect(restoreMatch({ ...opened, current: { ...opened.current, finished: 'checkout', remaining: 0 } })).toEqual({ ok: false, error: 'CORRUPT' });
    const tampered = structuredClone(mid);
    tampered.current.darts[0].score += 1;
    expect(restoreMatch(tampered)).toEqual({ ok: false, error: 'CORRUPT' });
    // 勝ち数と状態の不整合（Leg 中なのに勝者がいる）
    expect(restoreMatch({ ...mid, legWinner: 0 })).toEqual({ ok: false, error: 'CORRUPT' });
    expect(restoreMatch('x')).toEqual({ ok: false, error: 'NOT_OBJECT' });
  });

  it('計画・手番・着弾座標・区画・係数・保存にない項目の改ざんも拒否する（監査 P1-2 Major 1）', () => {
    const mid = JSON.parse(serializeMatch(throwNextDart(startVisit(productSolo(7)))));
    expect(restoreMatch(mid).ok).toBe(true);
    const cases: Array<[string, (m: typeof mid) => void]> = [
      ['計画の的が空', (m) => (m.current.plan = { ...m.current.plan, darts: [], step: 0 })],
      ['計画の進行位置', (m) => (m.current.plan = m.current.plan === null ? { darts: ['T20'], step: 2 } : { ...m.current.plan, step: m.current.plan.step + 1 })],
      ['着弾座標', (m) => (m.current.darts[0].point = m.current.darts[0].point === null ? { x: 0, y: 0 } : { ...m.current.darts[0].point, x: m.current.darts[0].point.x + 0.5 })],
      ['物理区画', (m) => (m.current.darts[0].region = m.current.darts[0].region === 'DB' ? 'SB' : 'DB')],
      ['基礎 σ', (m) => (m.players[0].baseSigma.lateSigma *= 1.01)],
      ['Leg 倍率', (m) => (m.players[0].legFactor *= 1.01)],
      ['ペルソナ', (m) => (m.players[0].persona = { ...m.players[0].persona, looseRate: m.players[0].persona.looseRate === 0.5 ? 0.4 : 0.5 })],
      ['実力', (m) => (m.players[0].ability = { first9: 85, average: 75 })],
      ['未知の項目', (m) => (m.extra = 1)],
    ];
    const accepted = cases.filter(([, edit]) => {
      const m = structuredClone(mid);
      edit(m);
      return restoreMatch(m).ok;
    });
    expect(accepted.map(([name]) => name)).toEqual([]);
    // JSON の 1e999 は Infinity になる。文字列化では null と区別できないが、型・値で比べて拒否する（監査 P1-3 Major 2）
    const infinite = JSON.parse(serializeMatch(productDual(11)).replace('"legWinner":null', '"legWinner":1e999'));
    expect(infinite.legWinner).toBe(Infinity);
    expect(restoreMatch(infinite)).toEqual({ ok: false, error: 'CORRUPT' });
    const nanLeg = JSON.parse(serializeMatch(productSolo(7)));
    nanLeg.players[0].legFactor = Number.NaN;
    expect(restoreMatch(nanLeg)).toEqual({ ok: false, error: 'CORRUPT' });
    // 空き要素（delete で長さを保ったまま要素を消す）は、選手・勝ち数・途中ビジットのどこでも拒否する（監査 P1-4 Major 1）
    const holes: Array<(m: typeof mid) => void> = [
      (m) => delete m.players[0],
      (m) => delete m.legWins[0],
      (m) => delete m.current.darts[0],
      // 添字以外のキー（構造化複製でも残る）も拒否する（監査 P1-5 Minor 1）
      (m) => (m.legWins.extra = 1),
      (m) => (m.current.darts.extra = 1),
      // 値が undefined の余分なキー（構造化複製では残る）も拒否する（監査 P1-6 Minor 1）
      (m) => (m.players[0].ability.extra = undefined),
      (m) => (m.extra = undefined),
      // 素のオブジェクト以外（Map・Date など）を同じキーの素のオブジェクトの位置に置く
      (m) => (m.players[0].ability = Object.assign(new Map(), m.players[0].ability)),
      (m) => (m.players[0].ability = Object.setPrototypeOf({ ...m.players[0].ability }, null)),
      // 列挙不可・アクセサ・シンボルのプロパティ（Object.keys に出ない）で値を変える（監査 P1-7 Minor 1）
      (m) => Object.defineProperty(m, 'legWinner', { value: 99, enumerable: false }),
      (m) => Object.defineProperty(m.legWins, 0, { value: 5, enumerable: false }),
      (m) => Object.defineProperty(m, 'leg', { get: () => 1, enumerable: true }),
      (m) => (m[Symbol('x')] = 1),
      // 例外を投げる getter・循環参照は、例外ではなく CORRUPT（監査 P1-8 Minor 1）
      (m) => Object.defineProperty(m, 'leg', { get: () => { throw new Error('boom'); }, enumerable: true }),
      (m) => (m.players[0].self = m.players[0]),
    ];
    const holeAccepted = holes.filter((edit) => {
      const m = structuredClone(mid);
      edit(m);
      return restoreMatch(m).ok;
    });
    expect(holeAccepted.length).toBe(0);
    // どんな値でも例外を外へ出さない（すべての罠が例外を投げる Proxy）
    const trap = () => {
      throw new Error('trap');
    };
    const hostile = new Proxy({}, { get: trap, getPrototypeOf: trap, ownKeys: trap, getOwnPropertyDescriptor: trap, has: trap });
    expect(restoreMatch(hostile).ok).toBe(false);
    expect(restoreMatch({ ...structuredClone(mid), players: new Proxy(structuredClone(mid).players, { get: trap }) }).ok).toBe(false);
    // 記述子の値（99）と読み取り時の値（null）が食い違う Proxy（監査 P1-9 Minor 2）
    const lyingTarget = JSON.parse(serializeMatch(productSolo(7)));
    lyingTarget.legWinner = 99;
    const lying = new Proxy(lyingTarget, { get: (t, k, r) => (k === 'legWinner' ? null : Reflect.get(t, k, r)) });
    expect(restoreMatch(lyingTarget).ok).toBe(false);
    expect(restoreMatch(lying).ok).toBe(false);
    // 作り直した値に undefined のキーがあっても、JSON（キーが消える）と構造化複製（残る）のどちらの保存も通る
    const live = throwNextDart(startVisit(productSolo(7)));
    expect(restoreMatch(structuredClone(live)).ok).toBe(true);
    expect(restoreMatch(JSON.parse(serializeMatch(live))).ok).toBe(true);
    // 0 と -0 は区別しない（JSON は -0 を 0 にし、IndexedDB は -0 を保つ）
    const zero = JSON.parse(serializeMatch(productSolo(7)));
    zero.legWins[0] = -0;
    expect(restoreMatch(zero).ok).toBe(true);
    // 2 人戦の開始直後に手番だけを後攻へ変える（後攻が最初に投げる）
    const start = JSON.parse(serializeMatch(productDual(11)));
    expect(restoreMatch(start).ok).toBe(true);
    expect(restoreMatch({ ...start, turn: 1 - start.legStarter })).toEqual({ ok: false, error: 'CORRUPT' });
    expect(restoreMatch({ ...start, turn: 1 - start.legStarter, legStarter: 1 - start.legStarter, firstStarter: 1 - start.legStarter })).toEqual({ ok: false, error: 'CORRUPT' });
    // 進み具合を偽る（Leg を先へ・ビジット数を大きく）
    expect(restoreMatch({ ...start, leg: 2 })).toEqual({ ok: false, error: 'CORRUPT' });
    const far = structuredClone(start);
    far.players[0].legVisits = 1e6;
    expect(restoreMatch(far)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('設定は丸め・クランプせずに拒否する', () => {
    expect(() => createMatch({ players: [{ ability: { first9: 70, average: 60 } }], bestOf: 3 as BestOf }, 1)).toThrow();
    expect(() => createMatch({ players: [], bestOf: 1 }, 1)).toThrow();
    expect(() => createMatch({ players: [{ ability: { first9: 140, average: 60 } }], bestOf: 1 }, 1)).toThrow();
    expect(() => createMatch({ players: [{ ability: { first9: 70, average: 60 }, baseSigma: SIGMA }], bestOf: 1 }, -1)).toThrow();
  });
});

describe('R05 試合進行', () => {
  it('同じ実力の 2 人でもペルソナと乱数ストリームは独立', () => {
    const s = dual(55);
    expect(JSON.stringify(s.players[0].persona)).not.toBe(JSON.stringify(s.players[1].persona));
    expect(s.players[0].rng.throw).not.toBe(s.players[1].rng.throw);
  });

  it.each([1, 3, 5, 7, 9] as const)('Bo%i: 過半数に達した直後に終わり、先攻は交代、各 Leg は両者 501、ペルソナは不変', (bestOf) => {
    const start = dual(1000 + bestOf, bestOf);
    const { state, visits, legStarts } = playAll(start);
    const need = legsToWin(bestOf);
    expect(Math.max(...state.legWins)).toBe(need);
    expect(Math.min(...state.legWins)).toBeLessThan(need);
    expect(state.legWins[0] + state.legWins[1]).toBe(state.leg);
    legStarts.forEach((s, i) => {
      expect(s.legStarter).toBe(i % 2 === 0 ? start.legStarter : 1 - start.legStarter);
      expect(s.players.map((p) => p.remaining)).toEqual([501, 501]);
      expect(s.players.map((p) => p.persona)).toEqual(start.players.map((p) => p.persona));
    });
    // 各 Leg の最初のビジットは先攻の選手。上がった後に追加のビジットはない。
    for (let leg = 1; leg <= state.leg; leg += 1) {
      const legVisits = visits.filter((v) => v.leg === leg);
      expect(legVisits[0].player).toBe(legStarts[leg - 1].legStarter);
      expect(legVisits[legVisits.length - 1].result).toBe('checkout');
      expect(legVisits.filter((v) => v.result === 'checkout')).toHaveLength(1);
    }
  });

  it('相手が先に上がった Leg の敗者は実際の残りのまま打ち切る（架空の完走を足さない）', () => {
    const { visits, state } = playAll(dual(77, 3));
    const lastLeg = visits.filter((v) => v.leg === state.leg);
    const loser = 1 - state.matchWinner!;
    const loserVisits = lastLeg.filter((v) => v.player === loser);
    expect(loserVisits.every((v) => v.result !== 'checkout')).toBe(true);
    expect(state.players[loser].remaining).toBeGreaterThan(0);
  });

  it('Leg ごとの好不調倍率は選手別・Leg 別に抽選され、Leg の途中では変わらない', () => {
    const { legStarts } = playAll(dual(4040, 9));
    const factors = legStarts.map((s) => s.players.map((p) => p.legFactor));
    expect(new Set(factors.flat()).size).toBe(factors.flat().length);
  });

  it('好不調倍率の分布は仮説どおり平均 1・変動係数 0.10（固定 seed で 20,000 回）', () => {
    const random = streamFrom(deriveSeed(0x1e9f, 1));
    const draws = Array.from({ length: 20000 }, () => drawLegFactor(random));
    const mean = draws.reduce((a, b) => a + b, 0) / draws.length;
    const sd = Math.sqrt(draws.reduce((a, b) => a + (b - mean) ** 2, 0) / draws.length);
    // 標準誤差: 平均 0.1/√20000 ≈ 0.0007、変動係数も同程度。許容幅はその約 7 倍。
    expect(Math.abs(mean - 1)).toBeLessThan(0.005);
    expect(Math.abs(sd / mean - 0.1)).toBeLessThan(0.005);
    expect(Math.min(...draws)).toBeGreaterThan(0);
  });

  it('BUST / GAME SHOT のビジットは記録投数が仕様どおり（上がり＝実本数、それ以外＝3）', () => {
    const { visits } = playAll(dual(9090, 5));
    for (const v of visits) {
      expect(v.recordedDarts).toBe(v.result === 'checkout' ? v.actualDarts : 3);
      if (v.result === 'bust') expect(v.scored).toBe(0);
      if (v.result === 'normal') expect(v.actualDarts).toBe(3);
    }
  });
});

describe('R14 長い Leg と実行時の制約（エンジン）', () => {
  it('非常に下手な選手の長い Leg も、研究上限（150）を超えて上がるまで続く（上限・自動終了なし）', () => {
    let s = createMatch({ players: [{ ability: { first9: 20, average: 18 }, baseSigma: { firstSigma: 400, lateSigma: 400 } }], bestOf: 1 }, 5);
    let last: CallerVisit | null = null;
    while (s.status === 'in-leg') {
      const r = playVisit(s);
      s = r.state;
      last = r.visit;
    }
    expect(last!.visitNumber).toBeGreaterThan(150);
    expect(last!.result).toBe('checkout');
  });

  it('CALLER エンジンは外部通信・タイマー・Math.random を使わない', () => {
    const dir = resolve(__dirname);
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => /\bfetch\(|XMLHttpRequest|WebSocket|setTimeout|setInterval|Math\.random/.test(readFileSync(resolve(dir, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
