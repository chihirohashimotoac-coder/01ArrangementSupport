import { describe, expect, it, vi } from 'vitest';
import { suggestFor } from '../engine/recovery/suggest';
import { evaluateLeave } from '../engine/setup/leaveQuality';
import { evaluateRound, evaluateRounds } from './evaluateRounds';
import { startEngineHost } from './host';
import { MAX_ROUNDS_PER_REQUEST, PROTOCOL, parseIncoming, type RoundInputV1 } from './protocol';

const round = (start: number, scored: number, extra: Partial<RoundInputV1> = {}): RoundInputV1 => ({
  id: 'r',
  start,
  scored,
  left: start - scored,
  darts: 3,
  finished: false,
  ...extra,
});
const request = (rounds: unknown[], extra: Record<string, unknown> = {}) => ({
  protocol: PROTOCOL,
  version: 1,
  type: 'evaluate-rounds',
  requestId: 'q1',
  rules: { out: 'double', bull: 'separate' },
  rounds,
  ...extra,
});

describe('parseIncoming（入出力スキーマ検証）', () => {
  it('別のプロトコルのメッセージは黙って無視する', () => {
    expect(parseIncoming({ type: 'evaluate-rounds' })).toEqual({ kind: 'ignore' });
    expect(parseIncoming('hello')).toEqual({ kind: 'ignore' });
    expect(parseIncoming(null)).toEqual({ kind: 'ignore' });
  });

  it('正しい要求を読む', () => {
    const parsed = parseIncoming(request([round(301, 60)]));
    expect(parsed.kind).toBe('evaluate');
  });

  it('未対応のバージョンは UNSUPPORTED_VERSION（対応版を添える）', () => {
    const parsed = parseIncoming(request([], { version: 2 }));
    expect(parsed).toMatchObject({ kind: 'error', code: 'UNSUPPORTED_VERSION', requestId: 'q1' });
  });

  it('Double Out・セパレートブル以外は UNSUPPORTED_RULES', () => {
    expect(parseIncoming(request([], { rules: { out: 'single', bull: 'separate' } }))).toMatchObject({ code: 'UNSUPPORTED_RULES' });
    expect(parseIncoming(request([], { rules: { out: 'double', bull: 'fat' } }))).toMatchObject({ code: 'UNSUPPORTED_RULES' });
    expect(parseIncoming(request([], { rules: undefined }))).toMatchObject({ code: 'UNSUPPORTED_RULES' });
  });

  it('形の崩れたラウンド・重複 ID・上限超過は評価しない', () => {
    expect(parseIncoming(request([{ ...round(301, 60), start: 3.5 }]))).toMatchObject({ code: 'INVALID_MESSAGE' });
    expect(parseIncoming(request([{ ...round(301, 60), darts: 4 }]))).toMatchObject({ code: 'INVALID_MESSAGE' });
    expect(parseIncoming(request([{ ...round(301, 60), finished: 1 }]))).toMatchObject({ code: 'INVALID_MESSAGE' });
    expect(parseIncoming(request([round(301, 60), round(241, 60)]))).toMatchObject({ code: 'INVALID_MESSAGE' });
    expect(parseIncoming(request([], { requestId: '' }))).toMatchObject({ code: 'INVALID_MESSAGE', requestId: null });
    const many = Array.from({ length: MAX_ROUNDS_PER_REQUEST + 1 }, (_, i) => ({ ...round(301, 60), id: `r${i}` }));
    expect(parseIncoming(request(many))).toMatchObject({ code: 'TOO_MANY_ROUNDS' });
  });

  it('要求に選手名などの余分な項目があっても、評価に渡すのは数値だけ', () => {
    const parsed = parseIncoming(request([{ ...round(301, 60), player: 'someone' }]));
    expect(parsed.kind === 'evaluate' && parsed.request.rounds[0]).toEqual(round(301, 60));
  });
});

describe('evaluateRound（既存エンジンとの一致）', () => {
  it('開始時の推奨は suggestFor の第 1 案そのもの（CHECKOUT）', () => {
    const result = evaluateRound(round(121, 60));
    expect(result.start).toMatchObject({ phase: 'checkout', checkoutChance: true });
    expect(result.start?.recommended?.routeText).toBe(suggestFor(121, 3).checkoutRoutes[0].routeText);
    expect(result.start?.recommended?.kind).toBe('checkout');
    expect(result.alternatives).toEqual([]); // 上がりを狙える場面では残し方を比べない
    expect(result.improvementJa).toBeNull();
  });

  it('SETUP 帯の推奨と代替は rankSetupRoutes の順（同じ残りはまとめる）', () => {
    const result = evaluateRound(round(301, 140)); // 161 が残る
    const setup = suggestFor(301, 3).setupRoutes;
    expect(result.start?.phase).toBe('setup');
    expect(result.start?.recommended?.routeText).toBe(setup[0].routeText);
    expect(result.alternatives[0].leave).toBe(setup[0].leave);
    expect(new Set(result.alternatives.map((a) => a.leave)).size).toBe(result.alternatives.length);
    expect(result.alternatives.length).toBeLessThanOrEqual(3);
  });

  it('残した数字の質は evaluateLeave と一致する（テンパイ・ボギー）', () => {
    const tenpai = evaluateRound(round(301, 140));
    expect(tenpai.outcome).toMatchObject({ left: 161, tenpai: true, bogey: false });
    expect(tenpai.outcome?.reasons.map((r) => r.label).length).toBe(evaluateLeave(161).codes.length);
    expect(tenpai.improvementJa).toBeNull();

    const bogey = evaluateRound(round(301, 142)); // 159 = Bogey
    expect(bogey.outcome).toMatchObject({ left: 159, tenpai: false, bogey: true, tier: 'bogey' });
    // 301 からはテンパイを作る得点が 3 本で届く → 結果としての注記（判断ミスとは言わない）
    expect(bogey.improvementJa).toContain('区別できません');
    expect(bogey.improvementJa).not.toMatch(/ミス|GOOD|BAD/u);
  });

  it.each([
    [185, 60, '基準ルートで S-BULL を使う', '125 残りの基準ルート（S-BULL → T20 → D20）は S-BULL を使います。D-BULL は要りません。'],
    [192, 60, '基準ルートで D-BULL を使う', '132 残りの基準ルート（S-BULL → T19 → D-BULL）は D-BULL を使います。D-BULL を使わない上がり方もあります。'],
    [230, 60, '上がりに D-BULL が要る', '170 残りは、どの組み立てでも D-BULL が要ります（T20 → T20 → D-BULL）。'],
  ])('%i から %i 点: BULL の案内は、必須のときだけ必須と書く', (start, scored, label, summary) => {
    expect(evaluateRound(round(start, scored)).outcome!.reasons).toContainEqual(expect.objectContaining({ label, summary }));
  });

  it('Bogey からの開始は NEXT VISIT の提案を推奨にする', () => {
    const result = evaluateRound(round(169, 9)); // 160
    expect(result.start).toMatchObject({ phase: 'bogey', checkoutChance: false, minDarts: null });
    expect(result.start?.recommended?.kind).toBe('next-visit');
    expect(result.start?.recommended?.leave).toBe(suggestFor(169, 3).nextVisitRoute?.leave);
  });

  it('チェックアウト成立は上がれる本数と合っているときだけ', () => {
    expect(evaluateRound(round(40, 40, { finished: true, darts: 1 }))).toMatchObject({ status: 'evaluated', outcome: { finished: true } });
    expect(evaluateRound(round(170, 170, { finished: true, darts: 3 })).status).toBe('evaluated');
    // 170 は 2 本では上がれない → 記録のつじつまが合わない
    expect(evaluateRound(round(170, 170, { finished: true, darts: 2 }))).toMatchObject({ status: 'not-evaluated', reason: 'INCONSISTENT', start: null });
    // Bogey の 169 で上がりはありえない
    expect(evaluateRound(round(169, 169, { finished: true })).reason).toBe('INCONSISTENT');
  });

  it('つじつまが合わない記録は評価しない', () => {
    expect(evaluateRound({ ...round(301, 60), left: 200 }).reason).toBe('INCONSISTENT'); // 引き算が合わない
    expect(evaluateRound(round(301, 179)).reason).toBe('INCONSISTENT'); // 3 本で取れない得点
    expect(evaluateRound(round(301, 181)).reason).toBe('INCONSISTENT');
    expect(evaluateRound(round(61, 60)).reason).toBe('INCONSISTENT'); // 1 残し
    expect(evaluateRound(round(60, 60)).reason).toBe('INCONSISTENT'); // 0 なのに上がっていない
    expect(evaluateRound(round(301, 60, { darts: 2 })).reason).toBe('INCONSISTENT'); // 上がり以外で 3 本未満
  });

  it('0 点（BUST と無得点は区別できない）は残し方を評価しないが、開始の事実は返す', () => {
    const result = evaluateRound(round(40, 0));
    expect(result).toMatchObject({ status: 'not-evaluated', reason: 'ZERO_SCORE', outcome: null });
    expect(result.start).toMatchObject({ left: 40, checkoutChance: true });
  });

  it('351 以上からは対象外', () => {
    expect(evaluateRound(round(501, 60))).toMatchObject({ status: 'not-evaluated', reason: 'OUT_OF_RANGE', start: { phase: 'above-range' } });
  });

  it('同じ記録は同じ結果（ID だけ差し替える）', () => {
    const [a, b] = evaluateRounds([{ ...round(301, 140), id: 'a' }, { ...round(301, 140), id: 'b' }]);
    expect(a.id).toBe('a');
    expect(b.id).toBe('b');
    expect({ ...a, id: 'x' }).toEqual({ ...b, id: 'x' });
  });
});

describe('evaluateRound（応答の不変条件：docs/INTEGRATION.md）', () => {
  it('開始点 2〜360 のどの記録でも、状態ごとの不変条件を満たす', () => {
    const violations: string[] = [];
    const scores = [0, 3, 26, 41, 57, 60, 81, 100, 140, 180];
    for (let start = 2; start <= 360; start++) {
      const records: RoundInputV1[] = scores
        .filter((scored) => scored <= start)
        .map((scored) => ({ id: 'x', start, scored, left: start - scored, darts: 3, finished: false }));
      records.push({ id: 'x', start, scored: start, left: 0, darts: 3, finished: true });
      for (const round of records) {
        const r = evaluateRound(round);
        const at = `${round.start}/${round.scored}/${round.finished}`;
        const { start: s, outcome: o, alternatives: alts } = r;
        if (r.reason === 'INCONSISTENT') {
          if (s !== null || o !== null) violations.push(`${at}: INCONSISTENT に start/outcome`);
          continue;
        }
        if (!s) {
          violations.push(`${at}: start がない`);
          continue;
        }
        if (s.left !== round.start) violations.push(`${at}: start.left`);
        if ((s.phase === 'checkout') !== s.checkoutChance) violations.push(`${at}: checkoutChance`);
        if ((s.phase === 'above-range') !== (s.left > 350)) violations.push(`${at}: above-range`);
        if ((s.phase === 'above-range') !== (r.reason === 'OUT_OF_RANGE')) violations.push(`${at}: OUT_OF_RANGE`);
        const rec = s.recommended;
        if (s.phase === 'above-range' ? rec !== null : rec === null) violations.push(`${at}: recommended の有無`);
        if (rec && (rec.kind === 'checkout') !== (s.phase === 'checkout')) violations.push(`${at}: recommended.kind`);
        if (rec && (rec.kind === 'checkout' ? rec.leave !== null : rec.leave === null || rec.leave < 2 || rec.leave >= s.left)) violations.push(`${at}: recommended.leave`);
        if (alts.length > 3 || new Set(alts.map((a) => a.leave)).size !== alts.length) violations.push(`${at}: alternatives の件数・重複`);
        if (alts.some((a) => a.leave < 2 || a.leave >= s.left)) violations.push(`${at}: alternatives.leave`);
        if (s.phase === 'checkout' && (alts.length > 0 || r.improvementJa !== null)) violations.push(`${at}: checkout に代替案`);
        if (r.status === 'not-evaluated') {
          if (o !== null || alts.length > 0 || r.improvementJa !== null) violations.push(`${at}: not-evaluated に評価`);
          if (r.reason === 'ZERO_SCORE' && (round.scored !== 0 || round.finished)) violations.push(`${at}: ZERO_SCORE`);
          continue;
        }
        if (!o || r.reason !== null) {
          violations.push(`${at}: evaluated の形`);
          continue;
        }
        if (o.finished !== round.finished || o.left !== round.left) violations.push(`${at}: outcome が入力と違う`);
        if (o.finished) {
          const quiet = o.tenpai === null && !o.bogey && o.tierJa === null && o.profileJa === null && o.standardRoute === null && o.reasons.length === 0;
          if (!quiet || alts.length > 0 || r.improvementJa !== null || s.phase !== 'checkout') violations.push(`${at}: 上がりの outcome`);
        } else if (o.left < 2 || o.tenpai === null || (o.tenpai && (o.bogey || r.improvementJa !== null))) {
          violations.push(`${at}: 未上がりの outcome`);
        }
      }
    }
    expect(violations).toEqual([]);
    // 開始点ごとに推奨を計算するため数秒かかる（既定の 5 秒に近いので明示する）。
  }, 20_000);
});

describe('startEngineHost（オリジン・送信元の検証）', () => {
  const engine = { name: '01ArrangementSupport', appVersion: 'v0', commit: 'test', protocolVersion: 1 } as const;
  const setup = () => {
    const listeners: ((event: MessageEvent) => void)[] = [];
    const self = { addEventListener: (_: string, fn: (event: MessageEvent) => void) => listeners.push(fn), removeEventListener: vi.fn() } as unknown as Window;
    const parent = { postMessage: vi.fn() } as unknown as Window & { postMessage: ReturnType<typeof vi.fn> };
    startEngineHost({ allowedOrigins: ['https://allowed.example'], engine, self, parent });
    const send = (data: unknown, origin = 'https://allowed.example', source: unknown = parent) =>
      listeners.forEach((fn) => fn({ data, origin, source } as MessageEvent));
    return { parent, send };
  };

  it('起動時に許可オリジンだけへ ready を送る（ワイルドカードを使わない）', () => {
    const { parent } = setup();
    expect(parent.postMessage).toHaveBeenCalledTimes(1);
    expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ready', engine }), 'https://allowed.example');
  });

  it('許可外のオリジン・親以外の送信元には応答しない', () => {
    const { parent, send } = setup();
    parent.postMessage.mockClear();
    send(request([round(301, 60)]), 'https://evil.example');
    send(request([round(301, 60)]), 'https://allowed.example', {});
    expect(parent.postMessage).not.toHaveBeenCalled();
  });

  it('評価結果を要求元のオリジンへ返し、同じ requestId は計算し直さない', () => {
    const { parent, send } = setup();
    parent.postMessage.mockClear();
    send(request([round(301, 60)]));
    send(request([round(301, 60)]));
    expect(parent.postMessage).toHaveBeenCalledTimes(2);
    const [first, second] = parent.postMessage.mock.calls;
    expect(first[1]).toBe('https://allowed.example');
    expect(first[0]).toMatchObject({ type: 'result', requestId: 'q1', engine, rounds: [{ id: 'r' }] });
    expect(second[0]).toBe(first[0]);
    // 同じ requestId でもラウンドが違えば（訂正された記録）、前の答えを使わない。
    send(request([round(301, 100)]));
    expect(parent.postMessage.mock.calls[2][0]).not.toBe(first[0]);
    expect(parent.postMessage.mock.calls[2][0]).toMatchObject({ rounds: [{ id: 'r', outcome: { left: 201 } }] });
  });

  it('未知の type・版の値をエラー文にそのまま返さない', () => {
    const { parent, send } = setup();
    parent.postMessage.mockClear();
    send({ protocol: 'oas-engine', version: 1, type: 'x'.repeat(100_000), requestId: 'q' });
    send(request([], { version: 'v'.repeat(100_000) }));
    for (const [message] of parent.postMessage.mock.calls) expect(JSON.stringify(message).length).toBeLessThan(2000);
  });

  it('不正なメッセージにはエラー応答（対応版つき）', () => {
    const { parent, send } = setup();
    parent.postMessage.mockClear();
    send(request([], { version: 9 }));
    expect(parent.postMessage.mock.calls[0][0]).toMatchObject({ type: 'error', code: 'UNSUPPORTED_VERSION', supportedVersions: [1] });
  });
});

describe('standard-routes（観戦画面のアガリ候補）', () => {
  it('基準ルートは getStandardRoute と同じ。Bogey は無い。2 つ目は推奨度 S・A だけ', async () => {
    const { buildStandardRouteTable } = await import('./standardRouteTable');
    const { getStandardRoute } = await import('../data/standardCheckoutRoutes');
    const table = buildStandardRouteTable();
    expect(table.three[121].route).toEqual(getStandardRoute(121)?.darts.map((d) => d.id));
    expect(table.three[159]).toBeUndefined();
    expect(table.three[121].second).toEqual({ route: ['T11', 'T16', 'D20'], grade: 'S' });
    expect(table.three[100].second).toBeNull(); // 2 位は D-BULL → D-BULL（B）
    expect(table.three[32].second).toBeNull(); // 2 位は D8 → D8（C）
    const grades = Object.values(table.three).flatMap((entry) => (entry.second ? [entry.second.grade] : []));
    expect(grades.every((grade) => grade === 'S' || grade === 'A')).toBe(true);
    for (const entry of Object.values(table.three)) expect(entry.second?.route).not.toEqual(entry.route);
    // 残り 2 本で変わるのは 51〜70 の導出規則 v2 だけ
    expect(Object.keys(table.two).map(Number).every((left) => left >= 51 && left <= 70)).toBe(true);
  });

  it('要求には表を返す', () => {
    expect(parseIncoming({ protocol: PROTOCOL, version: 1, type: 'standard-routes', requestId: 's1' })).toEqual({ kind: 'standard-routes', requestId: 's1' });
    expect(parseIncoming({ protocol: PROTOCOL, version: 2, type: 'standard-routes', requestId: 's1' })).toMatchObject({ code: 'UNSUPPORTED_VERSION' });
  });
});
