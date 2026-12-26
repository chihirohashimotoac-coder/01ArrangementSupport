/** SETUP の説明文が、実際の上がり方・到達可否と食い違わないこと（オーナー指示書 §5 の表示の不具合）。 */
import { describe, expect, it } from 'vitest';
import { requireDart } from '../../domain/dart';
import { evaluateSetupRoute, rankSetupRoutes } from './enumerate';

const reasonOf = (left: number, ids: readonly string[], code: string) =>
  evaluateSetupRoute(left, ids.length, ids.map(requireDart))!.reasons.find((reason) => reason.code === code);

describe('BULL の説明', () => {
  it('125: 基準ルート S-BULL → T20 → D20 は S-BULL を使うだけで、D-BULL は要らない', () => {
    const reason = reasonOf(245, ['T20', 'T20'], 'LEAVE_REQUIRES_BULL')!;
    expect(reason.label).toBe('基準ルートで S-BULL を使う');
    expect(reason.summary).toContain('S-BULL → T20 → D20');
    expect(reason.summary).toContain('D-BULL は要りません');
    expect(reason.weight).toBe(-8);
  });

  it('132: 基準ルートは D-BULL を使うが、使わずに上がる組み立てもある', () => {
    const reason = reasonOf(252, ['T20', 'T20'], 'LEAVE_REQUIRES_BULL')!;
    expect(reason.label).toBe('基準ルートで D-BULL を使う');
    expect(reason.summary).toContain('使わない上がり方もあります');
  });

  it('170: どの組み立てでも D-BULL が要る', () => {
    const reason = reasonOf(290, ['T20', 'T20'], 'LEAVE_REQUIRES_BULL')!;
    expect(reason.label).toBe('上がりに D-BULL が要る');
    expect(reason.summary).toContain('どの組み立てでも D-BULL が要ります');
  });
});

describe('テンパイを作れない残り', () => {
  it.each([[339, 3], [279, 2]])('%i / %i 本: 整えたとは書かず、点を削る 1 投だと書く', (left, darts) => {
    const top = rankSetupRoutes(left, darts)[0];
    const reason = top.reasons.find((item) => item.code === 'SETUP_THIRD_DART_ADJUST')!;
    expect(top.leaveTier).toBe('out-of-range');
    expect(reason.polarity).toBe('neutral');
    expect(reason.label).toBe('3投目は得点を削る');
    expect(reason.summary).not.toContain('整えて');
    expect(reason.summary).toContain('テンパイではありません');
  });

  it('219 / 1 本: 好意的な「整える」理由を出さない', () => {
    expect(JSON.stringify(rankSetupRoutes(219, 1)[0].reasons)).not.toMatch(/整え/);
  });
});
