/**
 * CALLER の E2E 用: 画面と同じ実エンジン・同じ seed で、各ビジットの正解を先に求める。
 * 製品に試験用の口を作らず、crypto.getRandomValues を固定値に差し替えて seed をそろえる。
 */
import type { Page } from '@playwright/test';
import { CALLER_PRESETS } from '../src/engine/caller/ability';
import type { CallerSettings } from '../src/engine/caller/contract';
import type { CallerVisit } from '../src/engine/caller/match';
import { answer, beginVisit, confirmVisit, continueLongLeg, createSession, nextLeg, revealNext } from '../src/engine/caller/session';

/** getRandomValues の全バイトをこの値にする（Uint32 の seed は 0x41414141）。 */
export const SEED_BYTE = 0x41;
export const SEED = 0x41414141;

export async function fixRandom(page: Page, seedByte = SEED_BYTE) {
  await page.addInitScript((byte) => {
    crypto.getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
      if (array !== null) new Uint8Array(array.buffer, array.byteOffset, array.byteLength).fill(byte);
      return array;
    };
  }, seedByte);
}

export function presetSettings(id: string, over: Partial<CallerSettings> = {}): CallerSettings {
  const p = CALLER_PRESETS.find((x) => x.id === id)!;
  const players = over.players ?? 1;
  return {
    players,
    bestOf: 1,
    abilities: Array.from({ length: players }, () => ({ first9: p.first9, average: p.average })),
    sameAbility: true,
    presetIds: Array.from({ length: players }, () => id),
    tempo: { kind: 'fixed', ms: 500 },
    timeLimitSeconds: null,
    ...over,
  };
}

/** 正しく回答し続けたときのビジット列（最大 limit 件）。 */
export function expectedVisits(settings: CallerSettings, seed = SEED, limit = 500): CallerVisit[] {
  let s = createSession(settings, seed, 'e2e', 0);
  const visits: CallerVisit[] = [];
  while (s.status !== 'complete' && visits.length < limit) {
    if (s.status === 'leg-break') s = nextLeg(s);
    if (s.status === 'long-leg-check') s = continueLongLeg(s);
    s = beginVisit(s);
    const v = s.pending!.visit;
    visits.push(v);
    while (s.pending!.stage === 'revealing') s = revealNext(s);
    if (v.result === 'bust') s = answer(s, { kind: 'bust' }).session;
    else if (v.result === 'checkout') s = answer(s, { kind: 'game-shot' }).session;
    else {
      s = answer(s, { kind: 'number', value: v.scored }).session;
      s = answer(s, { kind: 'number', value: v.remainingAfter }).session;
    }
    s = confirmVisit(s, 0).session;
  }
  return visits;
}
