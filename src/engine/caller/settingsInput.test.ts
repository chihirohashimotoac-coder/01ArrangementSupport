/** CALLER の設定入力の検証（丸めない・範囲外と未校正は開始不可・制限時間の境界）。 */
import { describe, expect, it } from 'vitest';
import { CALLER_PRESETS } from './ability';
import { DEFAULT_CALLER_PREFERENCES, buildSettings, parseAbility, type CallerPreferences } from './settingsInput';
import { loadCallerPreferences, sanitizeCallerPreferences, saveCallerPreferences } from '../../storage/callerSettings';

const custom = (first9: string, average: string) => ({ presetId: null, first9, average });
const prefs = (over: Partial<CallerPreferences>): CallerPreferences => ({ ...DEFAULT_CALLER_PREFERENCES, ...over });

describe('CALLER の設定入力', () => {
  it('初期値は 1 人・中級 70/60・一定 1.2 秒・制限時間 OFF', () => {
    const r = buildSettings(DEFAULT_CALLER_PREFERENCES);
    expect(r).toEqual({
      settings: {
        players: 1,
        bestOf: 1,
        abilities: [{ first9: 70, average: 60 }],
        sameAbility: true,
        presetIds: ['intermediate'],
        tempo: { kind: 'fixed', ms: 1200 },
        timeLimitSeconds: null,
      },
    });
  });

  it('全プリセットは開始できる', () => {
    const bad = CALLER_PRESETS.filter((p) => typeof parseAbility({ presetId: p.id, first9: '', average: '' }) === 'string');
    expect(bad).toEqual([]);
  });

  it('直接入力は整数か小数 1 桁だけ。丸め・寄せをせず、範囲外は理由と対応範囲を返す', () => {
    expect(parseAbility(custom('70', '60'))).toEqual({ first9: 70, average: 60 });
    expect(parseAbility(custom('70.5', '60.1'))).toEqual({ first9: 70.5, average: 60.1 });
    const errors = [custom('70.55', '60'), custom('', '60'), custom('abc', '60'), custom('-5', '60'), custom('1e2', '60'), custom('19.9', '18'), custom('130.1', '115')];
    expect(errors.map((c) => typeof parseAbility(c))).toEqual(errors.map(() => 'string'));
    expect(parseAbility(custom('70', '80'))).toMatch(/45\.0〜75\.0/);
  });

  it('2 人の同じ実力は 2 件に複製し、選手別はそれぞれ検証する', () => {
    const same = buildSettings(prefs({ players: 2, bestOf: 5, sameAbility: true }));
    expect('settings' in same && same.settings.abilities).toEqual([{ first9: 70, average: 60 }, { first9: 70, average: 60 }]);
    expect('settings' in same && same.settings.bestOf).toBe(5);
    const split = buildSettings(prefs({ players: 2, sameAbility: false, abilities: [{ presetId: 'pro', first9: '', average: '' }, custom('20', '99')] }));
    expect('issues' in split && split.issues.map((i) => i.field)).toEqual(['ability-1']);
  });

  it('制限時間は ON のとき 1〜300 秒の整数（任意入力の境界）', () => {
    const limit = (choice: string, text = '') => {
      const r = buildSettings(prefs({ timeLimitOn: true, timeLimitChoice: choice, timeLimitCustom: text }));
      return 'settings' in r ? r.settings.timeLimitSeconds : 'issue';
    };
    expect(limit('10')).toBe(10);
    expect(limit('custom', '1')).toBe(1);
    expect(limit('custom', '300')).toBe(300);
    expect([limit('custom', '0'), limit('custom', '301'), limit('custom', '2.5'), limit('custom', '')]).toEqual(['issue', 'issue', 'issue', 'issue']);
  });

  it('保存した設定の読めない値は既定値へ戻し、直接入力の文字列は変えない', () => {
    const s = sanitizeCallerPreferences({ players: 9, bestOf: 4, tempo: { kind: 'fixed', ms: 999 }, timeLimitChoice: '7', abilities: [custom('70.5', '61')] });
    expect(s.players).toBe(1);
    expect(s.bestOf).toBe(1);
    expect(s.tempo).toEqual({ kind: 'fixed', ms: 1200 });
    expect(s.timeLimitChoice).toBe('10');
    expect(s.abilities[0]).toEqual(custom('70.5', '61'));
    expect(sanitizeCallerPreferences('garbage')).toEqual(DEFAULT_CALLER_PREFERENCES);
  });

  it('開始できた直接入力（前後に空白を含む）は、空白を除いて保存し、次回も同じ値で読める', () => {
    const p = prefs({ abilities: [custom(`${' '.repeat(13)}70`, '60 '), DEFAULT_CALLER_PREFERENCES.abilities[1]], timeLimitOn: true, timeLimitChoice: 'custom', timeLimitCustom: ' 45 ' });
    expect('settings' in buildSettings(p)).toBe(true);
    saveCallerPreferences(p);
    const loaded = loadCallerPreferences();
    expect(loaded.abilities[0]).toEqual(custom('70', '60'));
    expect(loaded.timeLimitCustom).toBe('45');
    expect('settings' in buildSettings(loaded)).toBe(true);
  });
});
