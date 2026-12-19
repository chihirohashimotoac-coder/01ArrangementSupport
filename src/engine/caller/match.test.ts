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
  finishVisit,
  legsToWin,
  playVisit,
  restoreMatch,
  serializeMatch,
  startNextLeg,
  startVisit,
  throwNextDart,
  type BestOf,
  type CallerMatchState,
  type CallerVisit,
} from './match';
import { deriveSeed, streamFrom } from './rng';

const SIGMA = { firstSigma: 16, lateSigma: 18 };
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
    let s = solo(4242);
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

  it('知らない版・モデル版の違い・壊れた値は復元エラー（作り直さない）', () => {
    const raw = JSON.parse(serializeMatch(solo(1)));
    expect(restoreMatch({ ...raw, schemaVersion: 99 })).toEqual({ ok: false, error: 'UNKNOWN_SCHEMA' });
    expect(restoreMatch({ ...raw, modelVersion: 'other' })).toEqual({ ok: false, error: 'MODEL_MISMATCH' });
    const broken = structuredClone(raw);
    broken.players[0].rng.aim = -1;
    expect(restoreMatch(broken)).toEqual({ ok: false, error: 'CORRUPT' });
    // 途中のビジット・手番・勝ち数が壊れていれば、続きを投げる前に止める
    const mid = JSON.parse(serializeMatch(throwNextDart(startVisit(solo(1)))));
    expect(restoreMatch(mid).ok).toBe(true);
    for (const bad of [{ ...mid, current: {} }, { ...mid, current: { ...mid.current, darts: 'x' } }, { ...mid, turn: 1 }, { ...mid, legWins: [] }]) {
      expect(restoreMatch(bad)).toEqual({ ok: false, error: 'CORRUPT' });
    }
    // 0 投のまま上がった・保存された投とルールが合わない途中ビジットは拒否（監査 P1-1 Major 1）
    const opened = JSON.parse(serializeMatch(startVisit(solo(1))));
    expect(restoreMatch(opened).ok).toBe(true);
    expect(restoreMatch({ ...opened, current: { ...opened.current, finished: 'checkout', remaining: 0 } })).toEqual({ ok: false, error: 'CORRUPT' });
    const tampered = structuredClone(mid);
    tampered.current.darts[0].score += 1;
    expect(restoreMatch(tampered)).toEqual({ ok: false, error: 'CORRUPT' });
    // 勝ち数と状態の不整合（Leg 中なのに勝者がいる）
    expect(restoreMatch({ ...mid, legWinner: 0 })).toEqual({ ok: false, error: 'CORRUPT' });
    expect(restoreMatch('x')).toEqual({ ok: false, error: 'NOT_OBJECT' });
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
