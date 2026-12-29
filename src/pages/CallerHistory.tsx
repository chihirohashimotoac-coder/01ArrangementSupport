/**
 * CALLER の練習結果の詳細と履歴（一覧・詳細・削除）。指標は engine/caller/result.ts、保存は CallerStore。
 * 結果・履歴は試合が終わった後にだけ出す（プレイ中の未回答のビジットの真の値は出さない）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ui/Modal';
import { CALLER_PRESETS } from '../engine/caller/ability';
import {
  CALLER_HISTORY_LIMIT,
  type AnswerValue,
  type CallerHistoryEntry,
  type CallerSession,
  type CallerSettings,
  type CallerStore,
  type CallerVisitRecord,
} from '../engine/caller/contract';
import type { CallerDart } from '../engine/caller/match';
import { buildCallerResult, type CallerHistorySummary } from '../engine/caller/result';
import { FAILURE_JA, playerName } from './callerText';

const rate = (r: number | null) => (r === null ? '—' : `${(r * 100).toFixed(1)}%`);
const seconds = (ms: number | null) => (ms === null ? '—' : `${(ms / 1000).toFixed(1)} 秒`);
const decimal = (x: number | null) => (x === null ? '—' : x.toFixed(2));
const dateTime = (t: number) =>
  new Date(t).toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

function abilityLabel(ability: { first9: number; average: number }, presetId: string | null): string {
  const preset = CALLER_PRESETS.find((p) => p.id === presetId);
  return preset !== undefined ? preset.labelJa : `F9 ${ability.first9} / 3DA ${ability.average}`;
}

function dartLabel(d: CallerDart): string {
  if (d.result === 'out') return 'OUT';
  if (d.result === 'bounce') return 'BOUNCE OUT';
  const r = d.region ?? d.dartId;
  if (r === 'DB' || r === 'BULL') return 'D-BULL';
  if (r === 'SB') return 'S-BULL';
  return /^S[IO]\d+$/.test(r) ? `S${r.slice(2)}` : r;
}

function answerLabel(a: AnswerValue): string {
  return a.kind === 'number' ? String(a.value) : a.kind === 'bust' ? 'BUST' : 'GAME SHOT';
}

function outcomeLabel(r: CallerVisitRecord): string {
  const v = r.visit;
  return v.result === 'bust' ? 'BUST' : v.result === 'checkout' ? 'GAME SHOT' : `${v.scored} 点`;
}

/** 練習結果の指標と明細（結果画面・履歴の詳細で共通）。 */
export function CallerResultDetails({ settings, records }: { readonly settings: CallerSettings; readonly records: readonly CallerVisitRecord[] }) {
  const r = buildCallerResult(settings, records);
  const players = settings.players;
  const perPlayer: Array<[string, (i: number) => string]> = [
    ['3DA', (i) => decimal(r.players[i].summary.average)],
    ['First9', (i) => decimal(r.players[i].summary.first9)],
    ['Leg（勝ち / 終えた Leg）', (i) => `${r.players[i].stats.legsWon} / ${r.players[i].stats.legsPlayed}`],
    ['実投数 / 記録投数', (i) => `${r.players[i].stats.physicalDarts} / ${r.players[i].stats.recordedDarts}`],
    ['180', (i) => String(r.players[i].stats.oneEighties)],
    ['BUST', (i) => String(r.players[i].stats.busts)],
    ['MISS / BOUNCE OUT', (i) => `${r.players[i].stats.misses} / ${r.players[i].stats.bounces}`],
    ['ダブル狙いの命中率', (i) => rate(r.players[i].summary.doubleHitRate)],
    ['上がれる残りからの成功率', (i) => rate(r.players[i].summary.checkoutRate)],
  ];
  return (
    <div className="caller-result" data-testid="caller-result-details">
      <dl className="caller__stats">
        <div>
          <dt>回答したビジット</dt>
          <dd data-testid="caller-result-visits">{r.visits}</dd>
        </div>
        <div>
          <dt>一度で正解</dt>
          <dd data-testid="caller-result-first-try">{r.visits === 0 ? '—' : `${r.firstTry}（${rate(r.firstTryRate)}）`}</dd>
        </div>
        <div>
          <dt>誤答（回 / ビジット）</dt>
          <dd data-testid="caller-result-wrong">
            {r.wrong} / {r.wrongVisits}
          </dd>
        </div>
        <div>
          <dt>入力エラー</dt>
          <dd data-testid="caller-result-input-errors">{r.inputErrors}</dd>
        </div>
        <div>
          <dt>回答時間（平均 / 中央値）</dt>
          <dd data-testid="caller-result-time">
            {seconds(r.time.meanMs)} / {seconds(r.time.medianMs)}
          </dd>
        </div>
        <div>
          <dt>時間超過</dt>
          <dd data-testid="caller-result-over">{settings.timeLimitSeconds === null ? '—（制限なし）' : `${r.time.overLimit}（${rate(r.time.overLimitRate)}）`}</dd>
        </div>
      </dl>

      <table className="caller-result__table" data-testid="caller-result-stages">
        <caption>段階別の回答</caption>
        <thead>
          <tr>
            <th scope="col">段階</th>
            <th scope="col">試行</th>
            <th scope="col">誤答</th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['獲得点', r.stages.score],
              ['BUST / GAME SHOT', r.stages.special],
            ] as const
          ).map(([label, s]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{s.attempts}</td>
              <td>{s.wrong}</td>
            </tr>
          ))}
          <tr>
            <th scope="row">通常の 0 点と BUST の取り違え</th>
            <td colSpan={2}>{r.zeroBustConfusions}</td>
          </tr>
          <tr>
            <th scope="row">BUST と GAME SHOT の取り違え</th>
            <td colSpan={2}>{r.bustGameShotConfusions}</td>
          </tr>
        </tbody>
      </table>

      <table className="caller-result__table" data-testid="caller-result-players">
        <caption>選手別（自動の投擲）</caption>
        <thead>
          <tr>
            <th scope="col">指標</th>
            {Array.from({ length: players }, (_, i) => (
              <th key={i} scope="col">
                {playerName(players, i)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {perPlayer.map(([label, value]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              {Array.from({ length: players }, (_, i) => (
                <td key={i}>{value(i)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="caller__note">
        回答を確定したビジットだけを数えます（中止したときの回答中のビジットは含めません）。中止で途中になった Leg は、Leg 数と完全な First9 に含めません。
      </p>

      <details className="caller-result__visits">
        <summary>ビジットの明細（{records.length} 件）</summary>
        <div className="caller-result__scroll">
          <table className="caller-result__table" data-testid="caller-result-visit-table">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Leg</th>
                <th scope="col">選手</th>
                <th scope="col">開始</th>
                <th scope="col">着弾</th>
                <th scope="col">結果</th>
                <th scope="col">誤答</th>
                <th scope="col">時間</th>
                <th scope="col">残り</th>
              </tr>
            </thead>
            <tbody>
              {records.map((rec) => (
                <tr key={rec.visitId}>
                  <td>{rec.sequence}</td>
                  <td>{rec.visit.leg}</td>
                  <td>{playerName(players, rec.visit.player)}</td>
                  <td>{rec.visit.start}</td>
                  <td>{rec.visit.darts.map(dartLabel).join(' · ')}</td>
                  <td>{outcomeLabel(rec)}</td>
                  <td>{rec.wrong.length === 0 ? '—' : rec.wrong.map((w) => answerLabel(w.answer)).join('、')}</td>
                  <td>
                    {seconds(rec.elapsedMs)}
                    {rec.overLimit ? '（超過）' : ''}
                  </td>
                  <td>{rec.visit.remainingAfter}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function summaryLine(s: CallerHistorySummary): string {
  const mode = s.players === 1 ? '1人' : `2人・Best of ${s.bestOf}`;
  const ability = s.abilities.map((a, i) => abilityLabel(a, s.presetIds[i] ?? null)).join(' / ');
  return `${mode}・${ability}`;
}

function resultLine(s: CallerHistorySummary): string {
  const end = s.status === 'aborted' ? '中止' : s.players === 1 ? '完了' : `${playerName(2, s.winner ?? 0)} の勝ち`;
  const legs = s.legWins.reduce((a, b) => a + b, 0);
  return `${end}・Leg ${s.players === 2 ? s.legWins.join('−') : legs}・一度で正解 ${rate(s.firstTryRate)}・平均 ${seconds(s.meanAnswerMs)}`;
}

type Detail =
  | { readonly kind: 'loading'; readonly sessionId: string }
  | { readonly kind: 'ok'; readonly sessionId: string; readonly session: CallerSession; readonly visits: readonly CallerVisitRecord[] }
  | { readonly kind: 'message'; readonly sessionId: string; readonly text: string; readonly unreadable?: boolean };

/** 履歴（直近 100 件の完了・中止）。進行中の練習はここに出さず、削除の対象にもしない。 */
export function CallerHistoryView({ store, onBack }: { readonly store: CallerStore; readonly onBack: () => void }) {
  const [entries, setEntries] = useState<readonly CallerHistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [confirm, setConfirm] = useState<{ readonly kind: 'one'; readonly sessionId: string } | { readonly kind: 'all' } | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    void store.listHistory().then((list) => {
      if (!live) return;
      if (list.kind === 'ok') {
        setEntries(list.entries);
        setError(null);
      } else {
        setEntries([]);
        setError(`履歴を読み込めません。${FAILURE_JA[list.reason]}`);
      }
    });
    return () => {
      live = false;
    };
  }, [store, reload]);

  /** 詳細の読込みの通し番号。開き直す・一覧へ戻る・削除するたびに進め、古い読込みの結果は捨てる。 */
  const request = useRef(0);
  /** いま開いている記録（一覧なら null）。 */
  const opened = useRef<string | null>(null);
  const closeDetail = () => {
    request.current += 1;
    opened.current = null;
    setDetail(null);
  };
  const open = useCallback(
    async (sessionId: string) => {
      const current = (request.current += 1);
      opened.current = sessionId;
      setDetail({ kind: 'loading', sessionId });
      const r = await store.loadHistory(sessionId);
      if (current !== request.current) return;
      // 削除などの対象は、一覧で選んだ記録（保存先のキー）のまま持つ
      if (r.kind === 'ok') setDetail({ ...r, sessionId });
      else if (r.kind === 'none') setDetail({ kind: 'message', sessionId, text: 'この記録は見つかりません（削除済みの可能性があります）。' });
      else if (r.kind === 'unreadable') setDetail({ kind: 'message', sessionId, unreadable: true, text: 'この記録は壊れているか、形式が不明なため表示できません。削除はできます。' });
      else setDetail({ kind: 'message', sessionId, text: `この記録を読み込めません。${FAILURE_JA[r.reason]}` });
    },
    [store],
  );

  const remove = async () => {
    const target = confirm;
    setConfirm(null);
    if (target === null) return;
    const r = target.kind === 'all' ? await store.clearHistory() : await store.deleteHistory(target.sessionId);
    if (!r.ok) {
      setError(r.reason === 'conflict' ? '進行中の練習は削除できません。' : `削除できませんでした。${FAILURE_JA[r.reason]}`);
      return;
    }
    setError(null);
    // 待つ間に別の記録を開いていたら、その詳細は閉じない（すべて削除したときは、それも消えているので閉じる）
    if (target.kind === 'all' || target.sessionId === opened.current) closeDetail();
    setReload((n) => n + 1);
  };

  const detailId = detail === null ? null : detail.sessionId;

  return (
    <section className="caller caller--history" data-testid="caller-history" aria-label="CALLER の履歴">
      <div className="caller__intro">
        <h1>CALLER の履歴</h1>
        <p>
          完了・中止した練習を新しい順に、直近 {CALLER_HISTORY_LIMIT} 件まで保存します（超えた分は古いものから自動で削除）。進行中の練習はここに含まれず、削除もされません。履歴はこの端末の中だけに保存します。
        </p>
      </div>
      <div className="caller__overlay-actions">
        <button type="button" data-testid="caller-history-back" onClick={detail === null ? onBack : closeDetail}>
          {detail === null ? '設定に戻る' : '一覧に戻る'}
        </button>
        {detail === null && entries !== null && entries.length > 0 && (
          <button type="button" data-testid="caller-history-clear" onClick={() => setConfirm({ kind: 'all' })}>
            すべて削除
          </button>
        )}
        {detailId !== null && (
          <button type="button" data-testid="caller-history-delete" onClick={() => setConfirm({ kind: 'one', sessionId: detailId })}>
            この記録を削除
          </button>
        )}
      </div>
      {error !== null && (
        <p className="caller__warning" role="alert" data-testid="caller-history-error">
          {error}
        </p>
      )}

      {detail !== null ? (
        detail.kind === 'loading' ? (
          <p role="status">読み込んでいます…</p>
        ) : detail.kind === 'message' ? (
          <p data-testid="caller-history-detail-message">{detail.text}</p>
        ) : (
          <div data-testid="caller-history-detail">
            <p className="caller__overlay-title">
              {dateTime(detail.session.updatedAt)}・{detail.session.status === 'aborted' ? '中止' : '完了'}
            </p>
            <CallerResultDetails settings={detail.session.settings} records={detail.visits} />
          </div>
        )
      ) : entries === null ? (
        <p role="status">読み込んでいます…</p>
      ) : entries.length === 0 ? (
        <p data-testid="caller-history-empty">まだ履歴はありません。</p>
      ) : (
        <ol className="caller-history__list" data-testid="caller-history-list">
          {entries.map((e, i) => {
            const id = e.sessionId;
            // 保存先のキーが有効な id でない記録は、別の記録を指さないよう開く・削除を無効にする
            return id === null ? (
              <li key={`unidentified-${i}`}>
                <p className="caller-history__item" data-testid="caller-history-unidentified">
                  識別できない記録です。別の記録を誤って開いたり削除したりしないよう、開く・削除はできません（すべて削除でも残ります）。
                </p>
              </li>
            ) : (
              <li key={id}>
                <button type="button" className="caller-history__item" data-testid="caller-history-item" onClick={() => void open(id)}>
                  {e.summary === null ? (
                    <span>読めない記録（削除できます）</span>
                  ) : (
                    <>
                      <span className="caller-history__when">{dateTime(e.summary.finishedAt)}</span>
                      <span>{summaryLine(e.summary)}</span>
                      <span>{resultLine(e.summary)}</span>
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      )}

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.kind === 'all' ? 'CALLER の履歴をすべて削除しますか' : 'この記録を削除しますか'}
        confirmLabel="削除する"
        tone="danger"
        testId="caller-history-confirm"
        onCancel={() => setConfirm(null)}
        onConfirm={() => void remove()}
      >
        {confirm?.kind === 'all'
          ? '読めない記録も含めて、終わった練習の記録をすべて削除します。元に戻せません。進行中の練習と、識別できない記録は削除しません。'
          : detail?.kind === 'message' && detail.unreadable === true
            ? 'この読めない記録を削除します。元に戻せません。進行中の練習は削除されません。'
            : '削除した履歴は元に戻せません。進行中の練習は削除されません。'}
      </ConfirmDialog>
    </section>
  );
}
