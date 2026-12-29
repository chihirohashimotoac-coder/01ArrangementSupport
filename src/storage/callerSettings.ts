/**
 * CALLER の設定（次回の初期値）の保存。既存のキーとは別のキーに置き、既存の設定には触れない。
 *
 * 選手の実力の直接入力は入力文字列のまま保存する（丸め・範囲への寄せはしない。開始時に検証する）。
 * 読めない・知らない値の項目は既定値に戻す（試合中のパラメータには使わない）。
 */
import { readJson, writeOrKeep } from './localJson';
import { CALLER_PRESETS, DEFAULT_CALLER_PRESET_ID } from '../engine/caller/ability';
import type { TempoSetting } from '../engine/caller/contract';
import { BEST_OF_OPTIONS, type BestOf } from '../engine/caller/match';
import {
  DEFAULT_CALLER_PREFERENCES,
  DEFAULT_TIME_LIMIT,
  FIXED_TEMPOS,
  TIME_LIMIT_PRESETS,
  type CallerAbilityChoice,
  type CallerPreferences,
} from '../engine/caller/settingsInput';

export type { CallerPreferences };

export const CALLER_SETTINGS_KEY = 'oas.caller.settings.v1';

const str = (v: unknown, max = 12): string => (typeof v === 'string' && v.length <= max ? v : '');

function abilityChoice(v: unknown): CallerAbilityChoice {
  if (typeof v !== 'object' || v === null) return DEFAULT_CALLER_PREFERENCES.abilities[0];
  const o = v as Record<string, unknown>;
  const presetId = o.presetId === null ? null : CALLER_PRESETS.some((p) => p.id === o.presetId) ? (o.presetId as string) : DEFAULT_CALLER_PRESET_ID;
  return { presetId, first9: str(o.first9), average: str(o.average) };
}

function tempo(v: unknown): TempoSetting {
  if (typeof v === 'object' && v !== null) {
    const o = v as Record<string, unknown>;
    if (o.kind === 'persona') return { kind: 'persona' };
    if (o.kind === 'fixed' && (FIXED_TEMPOS as readonly unknown[]).includes(o.ms)) return { kind: 'fixed', ms: o.ms as (typeof FIXED_TEMPOS)[number] };
  }
  return DEFAULT_CALLER_PREFERENCES.tempo;
}

export function sanitizeCallerPreferences(raw: unknown): CallerPreferences {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_CALLER_PREFERENCES;
  const o = raw as Record<string, unknown>;
  const abilities = Array.isArray(o.abilities) ? o.abilities : [];
  const choice = str(o.timeLimitChoice);
  return {
    version: 1,
    players: o.players === 2 ? 2 : 1,
    bestOf: (BEST_OF_OPTIONS as readonly unknown[]).includes(o.bestOf) ? (o.bestOf as BestOf) : 1,
    sameAbility: o.sameAbility !== false,
    abilities: [abilityChoice(abilities[0]), abilityChoice(abilities[1])],
    tempo: tempo(o.tempo),
    timeLimitOn: o.timeLimitOn === true,
    timeLimitChoice: choice === 'custom' || (TIME_LIMIT_PRESETS as readonly number[]).map(String).includes(choice) ? choice : String(DEFAULT_TIME_LIMIT),
    timeLimitCustom: str(o.timeLimitCustom),
  };
}

export function loadCallerPreferences(): CallerPreferences {
  return sanitizeCallerPreferences(readJson<unknown>(CALLER_SETTINGS_KEY, null));
}

/** 前後の空白を除いて保存する（開始時の検証と同じ扱い。読込時の長さ制限で受理した値が消えないように）。 */
export function saveCallerPreferences(preferences: CallerPreferences): boolean {
  const trim = (c: CallerAbilityChoice): CallerAbilityChoice => ({ ...c, first9: c.first9.trim(), average: c.average.trim() });
  return writeOrKeep(CALLER_SETTINGS_KEY, {
    ...preferences,
    abilities: [trim(preferences.abilities[0]), trim(preferences.abilities[1])],
    timeLimitCustom: preferences.timeLimitCustom.trim(),
  });
}
