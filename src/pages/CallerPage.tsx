/**
 * CALLER（コーラー練習）。自動の投擲を 1 投ずつ観察し、獲得点 → 残り（または BUST / GAME SHOT）を答える。
 *
 * 進行・採点・保存は engine/caller（controller → session → match）が持つ。この画面は
 * - 開示済みの投と確認済みのスコアだけを描く（未開示の着弾・正解・真の残りを DOM / ARIA に出さない）
 * - 投擲間隔・確定表示・回答時間のタイマーを動かす（中断中・非表示中は止める）
 * だけを担う。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { Dartboard, type BoardMarker } from '../components/Dartboard';
import { RadioGroup } from '../components/ui/RadioGroup';
import { Select } from '../components/ui/Select';
import { ConfirmDialog } from '../components/ui/Modal';
import { announce } from '../components/liveAnnouncement';
import { CALLER_PRESETS } from '../engine/caller/ability';
import { CALLER_DRAFT_MAX, type CallerSettings, type LoadResult, type TempoSetting, type UnreadableReason } from '../engine/caller/contract';
import { CallerController, resultSaveState, type CallerInput } from '../engine/caller/controller';
import { callerController } from './callerSession';
import { BEST_OF_OPTIONS, type BestOf } from '../engine/caller/match';
import { ANSWER_RANGE, CONFIRM_MS, revealedDarts } from '../engine/caller/session';
import {
  FIXED_TEMPOS,
  TIME_LIMIT_MAX,
  TIME_LIMIT_MIN,
  TIME_LIMIT_PRESETS,
  buildSettings,
  type CallerAbilityChoice,
  type CallerPreferences,
  type SettingsIssue,
} from '../engine/caller/settingsInput';
import { callerUnsavedMarks, dropStaleCallerUnsaved, isCallerUnsaved, markCallerUnsaved } from '../storage/callerUnsavedMarker';
import { CallerHistoryView, CallerResultDetails } from './CallerHistory';
import { FAILURE_JA, playerName } from './callerText';
import { loadCallerPreferences, saveCallerPreferences } from '../storage/callerSettings';
import './CallerPage.css';

const UNREADABLE_JA: Readonly<Record<UnreadableReason, string>> = {
  'unknown-schema': '別の版のアプリで保存されたか、形式が分からないため再開できません。',
  'model-mismatch': '投擲モデルが更新されたため、この練習は再開できません（結果を変えないよう、投擲を引き直すことはしません）。',
  corrupt: '保存データが壊れているため再開できません。',
};

const CUSTOM = 'custom';
/** 回答時間の表示を更新する間隔（チェックポイントの期限が先ならそちらに合わせる）。 */
const CLOCK_MS = 250;

function randomUint32(): number {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0];
}

function newSessionId(): string {
  const a = new Uint32Array(4);
  crypto.getRandomValues(a);
  return Array.from(a, (n) => n.toString(16).padStart(8, '0')).join('');
}

const tempoLabel = (ms: number) => `一定 ${ms / 1000} 秒`;

export interface CallerPageProps {
  readonly onContextChange?: (label: string | null) => void;
  /** テスト用（既定はアプリで 1 つの進行役）。 */
  readonly controller?: CallerController;
}

export function CallerPage({ onContextChange, controller = callerController }: CallerPageProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const session = state.session;
  const over = session !== null && (session.status === 'complete' || session.status === 'aborted');
  const [showSettings, setShowSettings] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  /** 破棄の確認を待っている開始の設定。 */
  const pendingStart = useRef<CallerSettings | null>(null);

  const active = session !== null && !over;
  const [view, setView] = useState<'main' | 'history'>('main');

  // 保存先に残っている進行中の練習（この画面に試合が無いときだけ読む。検証済み・読めないものは消さない）
  const [saved, setSaved] = useState<LoadResult | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [reloadSaved, setReloadSaved] = useState(0);
  const [confirmDeleteSaved, setConfirmDeleteSaved] = useState(false);
  /** 「保存せずに続ける」の印を書けなかった（開き直したときに、失われた分があることを示せない）。 */
  const [markFailed, setMarkFailed] = useState(false);
  useEffect(() => {
    if (session !== null) return;
    let live = true;
    // 印の一覧は保存先を読む前に取る（読んだ保存先の進行中と一致しない印は、以後も有効にならないので消す。callerUnsavedMarker.ts）
    const marks = callerUnsavedMarks();
    void controller.store.loadActive().then((loaded) => {
      if (loaded.kind === 'none') dropStaleCallerUnsaved(marks, null);
      else if (loaded.kind === 'ok') dropStaleCallerUnsaved(marks, loaded.session);
      else if (loaded.kind === 'unreadable' && loaded.sessionId !== '' && loaded.revision !== null) {
        dropStaleCallerUnsaved(marks, { sessionId: loaded.sessionId, revision: loaded.revision });
      }
      if (live) setSaved(loaded);
    });
    return () => {
      live = false;
    };
  }, [controller, session, reloadSaved]);
  const refreshSaved = () => {
    setSaved(null);
    setReloadSaved((n) => n + 1);
  };
  const resumeSaved = () => {
    if (saved?.kind !== 'ok') return;
    setSavedNote(null);
    setSaved(null);
    if (!controller.restore(saved.session, saved.visits)) setReloadSaved((n) => n + 1);
  };
  const deleteUnreadable = async () => {
    setConfirmDeleteSaved(false);
    if (saved?.kind !== 'unreadable') return;
    const target = saved;
    setSaved(null); // 削除の結果が出るまで、再開・開始・もう一度の削除を受け付けない
    const r = await controller.store.discardUnreadable(target.sessionId, target.revision);
    setSavedNote(r.ok ? null : r.reason === 'conflict' ? '別のタブなどで更新されたため、削除しませんでした。最新の状態を確認してください。' : `削除できませんでした。${FAILURE_JA[r.reason]}`);
    refreshSaved();
  };
  const contextLabel = session !== null && !showSettings ? `Leg ${session.called.leg}` : null;
  useEffect(() => onContextChange?.(contextLabel), [contextLabel, onContextChange]);
  useEffect(() => () => onContextChange?.(null), [onContextChange]);

  const startWith = useCallback(
    async (settings: CallerSettings) => {
      // 保存先に残っている進行中は、読んだときの revision のまま破棄できたときだけ新しく始める（別のタブの更新は消さない）。
      if (session === null && saved?.kind === 'ok') {
        const target = saved.session;
        setSaved(null); // 破棄の結果が出るまで、同じ保存の再開・削除・もう一度の開始を受け付けない
        const r = await controller.store.discardActive(target.sessionId, target.revision);
        setReloadSaved((n) => n + 1);
        if (!r.ok) {
          setSavedNote(r.reason === 'conflict' ? '別のタブなどで更新されたため、破棄しませんでした。最新の状態を確認してください。' : `破棄できませんでした。${FAILURE_JA[r.reason]}`);
          return;
        }
      }
      setSavedNote(null);
      setMarkFailed(false);
      // 破棄の保存に失敗したら、元の試合のまま失敗の表示に任せる（開始しない）。
      if (session !== null && !over) {
        if (!(await controller.discard())) return;
      } else if (session !== null && !(await controller.close())) return; // 終了の保存の途中・古い snapshot の破棄の失敗
      setShowSettings(false);
      await controller.start(settings, randomUint32(), newSessionId());
    },
    [controller, session, over, saved],
  );

  const onSettingsScreen = session === null || (showSettings && state.failure === null);
  if (onSettingsScreen && view === 'history') return <CallerHistoryView store={controller.store} onBack={() => setView('main')} />;

  // 保存の失敗（設定画面からの破棄の失敗を含む）は練習画面の失敗表示で選ばせる。
  if (onSettingsScreen) {
    const savedOk = session === null && saved?.kind === 'ok' ? saved : null;
    return (
      <>
        <CallerSettingsView
          suspended={active}
          busy={state.busy || (session === null && saved === null)}
          blocked={session === null && saved?.kind === 'unreadable'}
          banner={
            session === null ? (
              <SavedSessionCard
                saved={saved}
                note={savedNote}
                onResume={resumeSaved}
                onDelete={() => setConfirmDeleteSaved(true)}
                onReload={refreshSaved}
              />
            ) : null
          }
          onHistory={() => setView('history')}
          onResume={() => setShowSettings(false)}
          onStart={(settings) => {
            pendingStart.current = settings;
            if (active || savedOk !== null) setConfirmDiscard(true);
            else void startWith(settings);
          }}
        />
        <ConfirmDialog
          open={confirmDeleteSaved}
          title="再開できない練習の保存を削除しますか"
          confirmLabel="削除する"
          tone="danger"
          testId="caller-delete-saved-dialog"
          onCancel={() => setConfirmDeleteSaved(false)}
          onConfirm={() => void deleteUnreadable()}
        >
          削除した保存は元に戻せません。
        </ConfirmDialog>
        <ConfirmDialog
          open={confirmDiscard}
          title="中断中の練習を破棄しますか"
          confirmLabel="破棄して新しく始める"
          tone="danger"
          testId="caller-discard-dialog"
          onCancel={() => setConfirmDiscard(false)}
          onConfirm={() => {
            setConfirmDiscard(false);
            if (pendingStart.current !== null) void startWith(pendingStart.current);
          }}
        >
          中断中の練習は元に戻せません。
        </ConfirmDialog>
      </>
    );
  }

  return (
    <CallerPlayView
      controller={controller}
      onSettings={() => setShowSettings(true)}
      onRestart={(settings) => void startWith(settings)}
      markFailed={markFailed}
      onContinueUnsaved={() => {
        // 保存先に残る古い snapshot を、次に開いたときに「最新ではない」と伝えるための印
        if (controller.lastSavedRevision() >= 0) setMarkFailed(!markCallerUnsaved(session.sessionId, controller.lastSavedRevision()));
        controller.continueUnsaved();
      }}
    />
  );
}

// --- 設定 ------------------------------------------------------------------

function AbilityField({
  index,
  label,
  choice,
  issue,
  onChange,
}: {
  readonly index: number;
  readonly label: string;
  readonly choice: CallerAbilityChoice;
  readonly issue: string | undefined;
  readonly onChange: (choice: CallerAbilityChoice) => void;
}) {
  const options = [
    ...CALLER_PRESETS.map((p) => ({ value: p.id, label: `${p.labelJa}（First9 ${p.first9} / 3DA ${p.average}）` })),
    { value: CUSTOM, label: '直接入力' },
  ];
  return (
    <div className="caller__ability" data-testid={`caller-ability-${index}`}>
      <Select
        label={label}
        value={choice.presetId ?? CUSTOM}
        options={options}
        testId={`caller-preset-${index}`}
        onChange={(value) => onChange({ ...choice, presetId: value === CUSTOM ? null : value })}
      />
      {choice.presetId === null && (
        <div className="caller__ability-custom">
          <label>
            <span>First9</span>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={choice.first9}
              data-testid={`caller-first9-${index}`}
              aria-invalid={issue !== undefined}
              onChange={(event) => onChange({ ...choice, first9: event.target.value })}
            />
          </label>
          <label>
            <span>3DA</span>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={choice.average}
              data-testid={`caller-average-${index}`}
              aria-invalid={issue !== undefined}
              onChange={(event) => onChange({ ...choice, average: event.target.value })}
            />
          </label>
        </div>
      )}
      {issue !== undefined && (
        <p className="caller__issue" role="alert" data-testid={`caller-issue-ability-${index}`}>
          {issue}
        </p>
      )}
    </div>
  );
}

/** 保存先に残っている進行中の練習（再開・読めない保存の削除・読込みの失敗）。 */
function SavedSessionCard({
  saved,
  note,
  onResume,
  onDelete,
  onReload,
}: {
  readonly saved: LoadResult | null;
  readonly note: string | null;
  readonly onResume: () => void;
  readonly onDelete: () => void;
  readonly onReload: () => void;
}) {
  const noteView = note !== null && (
    <p className="caller__warning" role="alert" data-testid="caller-saved-note">
      {note}
    </p>
  );
  if (saved === null) {
    return (
      <p className="caller__note" role="status" data-testid="caller-saved-loading">
        保存された練習を確認しています…
      </p>
    );
  }
  if (saved.kind === 'none') return noteView || null;
  if (saved.kind === 'error') {
    return (
      <div className="caller__suspended" data-testid="caller-saved-error">
        <p>保存された練習を確認できません。{FAILURE_JA[saved.reason]}</p>
        <button type="button" data-testid="caller-saved-reload" onClick={onReload}>
          もう一度確認
        </button>
        {noteView}
      </div>
    );
  }
  if (saved.kind === 'unreadable') {
    return (
      <div className="caller__suspended caller__suspended--alert" data-testid="caller-saved-unreadable">
        <p>
          保存された練習があります。{UNREADABLE_JA[saved.reason]}保存は残してあります。新しく始めるには、この保存を削除してください。
        </p>
        <button type="button" data-testid="caller-saved-delete" onClick={onDelete}>
          この保存を削除
        </button>
        {noteView}
      </div>
    );
  }
  const s = saved.session;
  const lost = isCallerUnsaved(s.sessionId, s.revision);
  const savedAt = new Date(s.updatedAt).toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="caller__suspended" data-testid="caller-saved">
      <p>
        中断中の練習があります（{s.settings.players === 1 ? '1人' : `2人・Best of ${s.settings.bestOf}`}・Leg {s.called.leg}・回答済み{' '}
        {s.completedVisits} ビジット）。最後に保存した時点から再開します。
      </p>
      {lost && (
        <p className="caller__warning" data-testid="caller-saved-lost">
          この練習は途中から「保存せずに続ける」で進めていたため、その後の進行は保存されていません。再開できるのは、最後に保存できた時点（回答済み {s.completedVisits} ビジット）からです。
        </p>
      )}
      <button type="button" className="caller__primary" data-testid="caller-resume-saved" onClick={onResume}>
        続きから再開
      </button>
      <span className="caller__note" data-testid="caller-saved-at">
        最終保存 {savedAt}
      </span>
      {noteView}
    </div>
  );
}

function CallerSettingsView({
  suspended,
  busy,
  blocked,
  banner,
  onHistory,
  onResume,
  onStart,
}: {
  readonly suspended: boolean;
  /** 破棄などの保存の途中・保存先の確認中（開始・再開を受け付けない）。 */
  readonly busy: boolean;
  /** 読めない進行中が保存先に残っている（削除するまで新しく始められない）。 */
  readonly blocked: boolean;
  readonly banner: ReactNode;
  readonly onHistory: () => void;
  readonly onResume: () => void;
  readonly onStart: (settings: CallerSettings) => void;
}) {
  const [prefs, setPrefs] = useState<CallerPreferences>(loadCallerPreferences);
  const [issues, setIssues] = useState<readonly SettingsIssue[]>([]);
  const update = (patch: Partial<CallerPreferences>) => {
    setIssues([]);
    setPrefs((p) => ({ ...p, ...patch }));
  };
  const setAbility = (index: 0 | 1, choice: CallerAbilityChoice) =>
    update({ abilities: index === 0 ? [choice, prefs.abilities[1]] : [prefs.abilities[0], choice] });
  const issueOf = (field: SettingsIssue['field']) => issues.find((i) => i.field === field)?.message;
  const dual = prefs.players === 2;

  const start = (event: FormEvent) => {
    event.preventDefault();
    if (busy || blocked) return;
    const result = buildSettings(prefs);
    if ('issues' in result) {
      setIssues(result.issues);
      return;
    }
    saveCallerPreferences(prefs);
    onStart(result.settings);
  };

  const tempoValue = prefs.tempo.kind === 'persona' ? 'persona' : String(prefs.tempo.ms);

  return (
    <form className="caller caller--settings" data-testid="caller-settings" onSubmit={start} noValidate>
      <header className="caller__intro">
        <h1>CALLER</h1>
        <p>自動で投げられるダーツを 1 本ずつ見て、獲得点と残り（または BUST / GAME SHOT）をコールします。</p>
        <button type="button" className="caller__link" data-testid="caller-open-history" onClick={onHistory}>
          履歴
        </button>
      </header>

      {banner}

      {suspended && (
        <div className="caller__suspended" data-testid="caller-suspended">
          <p>中断中の練習があります。</p>
          <button type="button" className="caller__primary" disabled={busy} data-testid="caller-resume-from-settings" onClick={onResume}>
            続きから再開
          </button>
        </div>
      )}

      <RadioGroup<1 | 2>
        legend="選手数"
        value={prefs.players}
        onChange={(players) => update({ players })}
        options={[
          { value: 1, label: '1人', testId: 'caller-players-1' },
          { value: 2, label: '2人対戦', testId: 'caller-players-2' },
        ]}
      />

      {dual && (
        <>
          <Select
            label="対戦形式"
            value={String(prefs.bestOf)}
            testId="caller-best-of"
            options={BEST_OF_OPTIONS.map((n) => ({ value: String(n), label: `Best of ${n}（先に ${(n + 1) / 2} Leg）` }))}
            onChange={(value) => update({ bestOf: Number(value) as BestOf })}
          />
          <RadioGroup<boolean>
            legend="対戦の実力設定"
            value={prefs.sameAbility}
            onChange={(sameAbility) => update({ sameAbility })}
            options={[
              { value: true, label: '同じ実力', testId: 'caller-same-ability' },
              { value: false, label: '選手別', testId: 'caller-split-ability' },
            ]}
          />
        </>
      )}

      <fieldset className="caller__fieldset">
        <legend>選手の実力</legend>
        <p className="caller__note">
          自動で投げる選手の実力（実力別プリセット）です。コーラーの計算の難しさとは別のものです。数値は長期平均の目標で、毎 Leg を合わせ込みません。
        </p>
        <AbilityField
          index={0}
          label={dual && !prefs.sameAbility ? 'Player 1' : '実力'}
          choice={prefs.abilities[0]}
          issue={issueOf('ability-0')}
          onChange={(choice) => setAbility(0, choice)}
        />
        {dual && !prefs.sameAbility && (
          <AbilityField index={1} label="Player 2" choice={prefs.abilities[1]} issue={issueOf('ability-1')} onChange={(choice) => setAbility(1, choice)} />
        )}
      </fieldset>

      <Select
        label="投擲間隔"
        value={tempoValue}
        testId="caller-tempo"
        options={[
          ...FIXED_TEMPOS.map((ms) => ({ value: String(ms), label: tempoLabel(ms) })),
          { value: 'persona', label: '選手ごとのテンポ（0.7〜1.8 秒、試合中は一定）' },
        ]}
        onChange={(value) =>
          update({ tempo: value === 'persona' ? { kind: 'persona' } : ({ kind: 'fixed', ms: Number(value) } as TempoSetting) })
        }
      />

      <RadioGroup<boolean>
        legend="回答時間の制限"
        value={prefs.timeLimitOn}
        onChange={(timeLimitOn) => update({ timeLimitOn })}
        options={[
          { value: false, label: 'OFF', testId: 'caller-limit-off' },
          { value: true, label: 'ON', testId: 'caller-limit-on' },
        ]}
      />
      {prefs.timeLimitOn && (
        <div className="caller__limit">
          <Select
            label="制限時間"
            value={prefs.timeLimitChoice}
            testId="caller-limit-seconds"
            options={[...TIME_LIMIT_PRESETS.map((s) => ({ value: String(s), label: `${s} 秒` })), { value: CUSTOM, label: '任意の秒数' }]}
            onChange={(timeLimitChoice) => update({ timeLimitChoice })}
          />
          {prefs.timeLimitChoice === CUSTOM && (
            <label className="caller__limit-custom">
              <span>
                秒数（{TIME_LIMIT_MIN}〜{TIME_LIMIT_MAX} の整数）
              </span>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={prefs.timeLimitCustom}
                data-testid="caller-limit-custom"
                aria-invalid={issueOf('time-limit') !== undefined}
                onChange={(event) => update({ timeLimitCustom: event.target.value })}
              />
            </label>
          )}
          {issueOf('time-limit') !== undefined && (
            <p className="caller__issue" role="alert" data-testid="caller-issue-time-limit">
              {issueOf('time-limit')}
            </p>
          )}
        </div>
      )}

      <p className="caller__note">
        501・ダブルアウト・ブル 25 / 50。2人対戦の先攻は開始時に抽選し、以降の Leg は交代します。進行中の練習はこの端末に保存し、再読み込みしても続きから再開できます（回答中の時間は最後の約 1 秒が失われることがあります）。
      </p>

      <button type="submit" className="caller__primary caller__start" disabled={busy || blocked} data-testid="caller-start">
        {suspended ? '新しく始める' : '開始'}
      </button>
    </form>
  );
}

// --- 練習 ------------------------------------------------------------------

function CallerPlayView({
  controller,
  onSettings,
  onRestart,
  markFailed,
  onContinueUnsaved,
}: {
  readonly controller: CallerController;
  readonly onSettings: () => void;
  readonly onRestart: (settings: CallerSettings) => void;
  readonly markFailed: boolean;
  readonly onContinueUnsaved: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const session = state.session!;
  const pending = session.pending;
  const players = session.settings.players;
  const stage = pending?.stage ?? null;
  const visitId = pending?.visitId ?? null;
  const halted = state.failure !== null || state.displayError !== null;
  const running = session.status === 'active' && !halted;
  const answering = running && !state.busy && (stage === 'score' || stage === 'remaining');
  const hold = state.hold;
  /** hold 中に見せる、確定したビジットの明細。 */
  const held = hold !== null ? state.records[state.records.length - 1] : undefined;
  const [confirmAbort, setConfirmAbort] = useState(false);

  // 次のビジット（全投を確定し、保存を確認してから開示）。
  useEffect(() => {
    if (running && !state.busy && hold === null && pending === null && session.match.status === 'in-leg') controller.next();
  }, [controller, running, state.busy, hold, pending, session.match.status]);

  // 1 投ずつ開示する。
  const tempo = session.settings.tempo;
  const tempoMs =
    tempo.kind === 'fixed' ? tempo.ms : pending !== null ? session.match.players[pending.visit.player].persona.tempoMs : 1200;
  const revealed = pending?.revealed ?? 0;
  useEffect(() => {
    // 保存の再試行中（busy）は待ち、終わったら改めて数え直す（再試行中に発火して開示が止まらないように）。
    if (!running || state.busy || stage !== 'revealing' || !state.revealReady || visitId === null) return;
    const timer = window.setTimeout(() => controller.reveal(visitId, revealed), tempoMs);
    return () => window.clearTimeout(timer);
  }, [controller, running, state.busy, stage, state.revealReady, visitId, revealed, tempoMs]);

  // 正解したら確定を保存し、成功後に結果と更新済みスコアを 0.6 秒見せてから次へ進む。
  useEffect(() => {
    if (running && !state.busy && stage === 'confirming' && visitId !== null) void controller.confirm(visitId);
  }, [controller, running, state.busy, stage, visitId]);
  const holding = hold !== null && !halted && session.status !== 'paused';
  useEffect(() => {
    if (!holding || hold === null) return;
    const timer = window.setTimeout(() => controller.release(hold), CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [controller, holding, hold]);

  // 回答時間（単調時刻の差分を積算。回答中だけ）。
  // 次の更新は CLOCK_MS とチェックポイントの期限の早いほうに予約する（更新間隔の端数で期限を過ぎないように）。
  const lastTick = useRef<number | null>(null);
  const flushClock = useCallback(() => {
    if (lastTick.current === null) return;
    const now = performance.now();
    controller.tick(now - lastTick.current);
    lastTick.current = now;
  }, [controller]);
  useEffect(() => {
    if (!answering) return;
    lastTick.current = performance.now();
    let timer = 0;
    const schedule = () => {
      const due = controller.checkpointDueIn();
      timer = window.setTimeout(step, due === null ? CLOCK_MS : Math.max(1, Math.min(CLOCK_MS, due)));
    };
    const step = () => {
      flushClock();
      schedule();
    };
    schedule();
    return () => {
      flushClock();
      window.clearTimeout(timer);
      lastTick.current = null;
    };
  }, [controller, answering, visitId, flushClock]);
  // 非表示になる・画面を離れるときは、直前までの回答時間を精算してから中断する（明示的に再開するまで時間も開示も止める）。
  // 非表示のまま開いた（破棄の保存を待つ間にタブを隠した等）ときも、開いた時点で中断する。
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const suspend = () => {
      flushClock();
      controller.pause();
    };
    const onVisibility = () => {
      if (document.hidden) suspend();
    };
    if (document.hidden) suspend();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      mounted.current = false;
      flushClock();
      // 開発時の StrictMode の再実行（すぐに同じ画面が戻る）では中断せず、本当に離れたときだけ中断する。
      queueMicrotask(() => {
        if (!mounted.current) controller.pause();
      });
    };
  }, [controller, flushClock]);

  useEffect(() => {
    if (state.feedback !== null) announce(state.feedback.kind === 'wrong' ? '不正解、もう一度' : '入力を確認してください');
  }, [state.feedback]);
  useEffect(() => {
    if (stage === 'confirming') announce('正解');
    if (stage === 'remaining') announce('獲得点は正解。次は残り点を入力してください');
  }, [stage, visitId]);

  // 開始時とビジットごとに、残り点と盤面が見える位置へ戻す（設定画面のスクロール位置を持ち越さない）。
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    if (visitId !== null) top.current?.scrollIntoView?.({ block: 'start' });
  }, [visitId]);

  // 表示した時点の回答の数（専用ボタンの押し直しを、同じ表示からの二重の処理と区別するため。controller.submit）
  const basis = (pending?.wrong.length ?? 0) + (pending?.inputErrors ?? 0);
  const submit = (input: CallerInput) => {
    if (!answering || visitId === null || (stage !== 'score' && stage !== 'remaining')) return;
    flushClock();
    controller.submit(visitId, stage, input, basis);
  };
  const pauseNow = () => {
    flushClock();
    controller.pause();
  };

  // 開示済みの投（hold 中は確定したビジットの全投）。revealedDarts は pending と開示数だけで決まる。
  const shown = useMemo(
    () => (held !== undefined ? held.display.map((display) => ({ display })) : revealedDarts(session)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visitId, revealed, held],
  );
  const shownId = held?.visitId ?? visitId;
  const markers = useMemo<BoardMarker[]>(
    () =>
      // 番号は投げた順（盤の外に外れた投は欠番になる）。
      shown.flatMap(({ display }, i) =>
        display.kind === 'board' ? [{ id: `${shownId}-${i}`, x: display.x, y: display.y, kind: 'caller' as const, number: i + 1 }] : [],
      ),
    [shown, shownId],
  );
  const slots = useMemo(() => {
    return [0, 1, 2].map((i) => {
      const d = shown[i];
      if (d === undefined) return { text: '—', label: `${i + 1}投目: 未表示` };
      if (d.display.kind === 'slot') return { text: d.display.label, label: `${i + 1}投目: ${d.display.label}` };
      return { text: '●', label: `${i + 1}投目: 盤面` };
    });
  }, [shown]);

  const current = pending?.visit.player ?? held?.visit.player ?? session.match.turn;
  const limit = session.settings.timeLimitSeconds;
  const timing = pending ?? held;
  const elapsed = timing?.elapsedMs ?? 0;
  const clock =
    limit === null
      ? `${Math.floor(elapsed / 1000)} 秒`
      : timing?.overLimit
        ? '残り 0 秒・時間超過'
        : `残り ${Math.max(0, Math.ceil((limit * 1000 - elapsed) / 1000))} 秒`;
  const showClock = stage === 'score' || stage === 'remaining' || stage === 'confirming' || held !== undefined;

  return (
    <section ref={top} className="caller caller--play" data-count={players} data-testid="caller-play" aria-label="CALLER の練習">
      <div className="caller__scoreboard" data-testid="caller-scoreboard">
        <p className="caller__leg" data-testid="caller-leg">
          Leg {session.called.leg}
          {players === 2 && ` ・ Best of ${session.settings.bestOf}`}
        </p>
        <ol className="caller__players" data-count={players}>
          {session.called.remaining.map((left, i) => (
            <li
              key={i}
              className="caller__player"
              data-current={i === current ? 'true' : undefined}
              data-testid={`caller-player-${i}`}
              aria-current={i === current ? 'true' : undefined}
            >
              <span className="caller__player-name">
                {playerName(players, i)}
                {i === current && <span className="caller__thrower">投擲中</span>}
              </span>
              {players === 2 && (
                <span className="caller__legs" data-testid={`caller-legs-${i}`}>
                  Leg {session.called.legWins[i]}
                </span>
              )}
              <span className="caller__left">
                <span className="caller__left-label">LEFT</span>
                <span className="caller__left-value" data-testid={`caller-left-${i}`}>
                  {left}
                </span>
              </span>
              <span className="caller__last" data-testid={`caller-last-${i}`}>
                直前 {session.called.lastScored[i] ?? '—'}
              </span>
            </li>
          ))}
        </ol>
      </div>

      <div className="caller__board">
        <Dartboard
          markers={markers}
          disabled
          dimWhenDisabled={false}
          ariaLabel="ダーツボード（表示のみ）。着弾は投げた順の番号を入れた丸で示します。"
        />
        <ol className="caller__slots" aria-label="この投擲の表示" data-testid="caller-slots">
          {slots.map((slot, i) => (
            <li key={i} className="caller__slot" data-testid={`caller-slot-${i}`} aria-label={slot.label}>
              <span className="caller__slot-index" aria-hidden="true">
                {i + 1}
              </span>
              <span className="caller__slot-text" aria-hidden="true">
                {slot.text}
              </span>
            </li>
          ))}
        </ol>
        <div className="caller__controls">
          <button type="button" data-testid="caller-pause" disabled={session.status !== 'active' || halted} onClick={pauseNow}>
            中断
          </button>
          <button type="button" data-testid="caller-abort" disabled={halted || state.busy} onClick={() => setConfirmAbort(true)}>
            中止
          </button>
        </div>
      </div>

      <div className="caller__answer" data-testid="caller-answer">
        <div className="caller__answer-head">
          <p className="caller__start-left" data-testid="caller-start-left">
            {playerName(players, current)} ・ 開始 LEFT {held?.visit.start ?? session.called.remaining[current]}
          </p>
          <p className="caller__feedback" data-testid="caller-feedback" aria-hidden="true">
            {state.feedback?.kind === 'wrong'
              ? '不正解、もう一度'
              : state.feedback?.kind === 'input-error'
                ? `${stage === 'remaining' ? `0〜${ANSWER_RANGE.remaining}` : `0〜${ANSWER_RANGE.score}`} の整数で入力してください`
                : ''}
          </p>
          {/* 獲得点のあとも同じビジットの続き。印が残るのを「次へ進んでいない」と迷わせない。 */}
          {stage === 'remaining' && state.feedback === null && (
            <p className="caller__next" data-testid="caller-next">
              {pending?.scoreFixed} 点は正解 → 次は残り点
            </p>
          )}
          {showClock && (
            <p className="caller__clock" data-testid="caller-clock" data-over={timing?.overLimit ? 'true' : undefined}>
              {clock}
            </p>
          )}
        </div>

        {stage === 'confirming' || held !== undefined ? (
          <p className="caller__correct" data-testid="caller-correct">
            正解
            {held !== undefined && (
              <span className="caller__correct-result" data-testid="caller-correct-result">
                {held.visit.result === 'bust' ? 'BUST' : held.visit.result === 'checkout' ? 'GAME SHOT' : `${held.visit.scored} 点 → 残り ${held.visit.remainingAfter}`}
              </span>
            )}
          </p>
        ) : (
          <AnswerForm
            key={`${visitId}:${stage}`}
            stage={stage === 'remaining' ? 'remaining' : 'score'}
            enabled={answering}
            scoreFixed={pending?.scoreFixed ?? null}
            feedbackSeq={state.feedback?.seq ?? 0}
            initialText={pending?.draft?.stage === stage ? pending.draft.text : ''}
            onDraft={(text) => visitId !== null && (stage === 'score' || stage === 'remaining') && controller.setDraft(visitId, stage, text)}
            onSubmit={submit}
          />
        )}

        {state.unsaved && (
          <p className="caller__warning" data-testid="caller-unsaved">
            保存せずに続けています。ここから先の進行は保存されません。画面を閉じる・再読み込みすると、最後に保存できた時点まで戻ります。
            {markFailed && 'この端末に印を残せなかったため、次に開いたときに「保存されていない進行があった」とは表示されません。'}
          </p>
        )}

        {/* 最後のビジットの確定表示（0.6 秒）の間も、終了の保存中であることを示す（結果の画面は確定表示の後に出る） */}
        {hold !== null && resultSaveState(state) === 'saving' && (
          <p role="status" className="caller__note" data-testid="caller-result-saving">
            結果を保存しています…
          </p>
        )}
      </div>

      {session.status === 'paused' && !halted && (
        <div className="caller__overlay" data-testid="caller-paused" role="dialog" aria-modal="false" aria-label="中断中">
          <p className="caller__overlay-title">中断中</p>
          <p>時間と投擲を止めています。</p>
          <div className="caller__overlay-actions">
            <button type="button" className="caller__primary" autoFocus disabled={state.busy} data-testid="caller-resume" onClick={() => controller.resume()}>
              再開
            </button>
            <button type="button" data-testid="caller-to-settings" onClick={onSettings}>
              設定に戻る
            </button>
          </div>
        </div>
      )}

      {session.status === 'long-leg-check' && !halted && hold === null && (
        <div className="caller__overlay" data-testid="caller-long-leg" role="dialog" aria-modal="false" aria-label="長い Leg の確認">
          <p className="caller__overlay-title">この Leg は 100 ビジットに達しました</p>
          <p>自動では終わりません。続けるか、中断・中止を選んでください。</p>
          <div className="caller__overlay-actions">
            <button type="button" className="caller__primary" autoFocus data-testid="caller-long-continue" onClick={() => controller.continueLongLeg()}>
              続ける
            </button>
            <button type="button" data-testid="caller-long-pause" onClick={pauseNow}>
              中断
            </button>
            <button type="button" data-testid="caller-long-abort" onClick={() => setConfirmAbort(true)}>
              中止
            </button>
          </div>
        </div>
      )}

      {session.status === 'leg-break' && !halted && hold === null && (
        <div className="caller__overlay" data-testid="caller-leg-break" role="dialog" aria-modal="false" aria-label="Leg の結果">
          <p className="caller__overlay-title">
            Leg {session.called.leg}：{playerName(players, session.match.legWinner ?? 0)} の勝ち
          </p>
          <p>
            Leg {session.called.legWins.join(' − ')}
          </p>
          <div className="caller__overlay-actions">
            <button type="button" className="caller__primary" autoFocus data-testid="caller-next-leg" onClick={() => controller.nextLeg()}>
              次のLeg
            </button>
          </div>
        </div>
      )}

      {(session.status === 'complete' || session.status === 'aborted') && !halted && hold === null && (
        <CallerResult controller={controller} onSettings={() => void controller.close()} onRestart={onRestart} />
      )}

      {halted && (
        <div className="caller__overlay caller__overlay--alert" data-testid="caller-failure" role="alertdialog" aria-label="続行できません">
          {state.displayError !== null ? (
            <>
              <p className="caller__overlay-title">着弾を安全に表示できません</p>
              <p>投擲の結果は変えずに、ここで止めています。</p>
              <div className="caller__overlay-actions">
                <button type="button" autoFocus data-testid="caller-failure-abort" onClick={() => void controller.abort()}>
                  中止
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="caller__overlay-title">保存できませんでした</p>
              <p data-testid="caller-failure-reason">{FAILURE_JA[state.failure!]}</p>
              <div className="caller__overlay-actions">
                {state.failure !== 'conflict' && (
                  <button type="button" className="caller__primary" autoFocus data-testid="caller-retry" onClick={() => void controller.retry()}>
                    再試行
                  </button>
                )}
                {state.failure !== 'conflict' && state.failedDiscard ? (
                  // 破棄の失敗: 保存せずに進めると保存先に古い試合が残るので、やめて元に戻すかを選ぶ。
                  <button type="button" data-testid="caller-cancel-discard" onClick={() => controller.cancel()}>
                    やめる
                  </button>
                ) : (
                  <>
                    {state.failure !== 'conflict' && (
                      <button type="button" data-testid="caller-continue-unsaved" onClick={onContinueUnsaved}>
                        保存せずに続ける
                      </button>
                    )}
                    <button type="button" autoFocus={state.failure === 'conflict'} data-testid="caller-abandon" onClick={() => void controller.abandon()}>
                      {state.failure === 'conflict' ? '終了して設定へ' : '中止'}
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmAbort}
        title="練習を中止しますか"
        confirmLabel="中止する"
        tone="danger"
        testId="caller-abort-dialog"
        onCancel={() => setConfirmAbort(false)}
        onConfirm={() => {
          setConfirmAbort(false);
          void controller.abort();
        }}
      >
        中止した練習は GAME SHOT・完走として数えません。
      </ConfirmDialog>
    </section>
  );
}

/** 回答欄（ビジット・段階ごとに作り直す。始めの値は保存した未送信の入力、無ければ空）。 */
function AnswerForm({
  stage,
  enabled,
  scoreFixed,
  feedbackSeq,
  initialText,
  onDraft,
  onSubmit,
}: {
  readonly stage: 'score' | 'remaining';
  readonly enabled: boolean;
  readonly scoreFixed: number | null;
  readonly feedbackSeq: number;
  readonly initialText: string;
  readonly onDraft: (text: string) => void;
  readonly onSubmit: (input: CallerInput) => void;
}) {
  const [text, setText] = useState(initialText);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // 誤答のあとの最初の入力は、前の答えを置き換える。
  const replace = useRef(false);
  useEffect(() => {
    if (enabled) inputRef.current?.focus({ preventScroll: true });
  }, [enabled]);
  useEffect(() => {
    if (feedbackSeq > 0) {
      replace.current = true;
      inputRef.current?.select();
    }
  }, [feedbackSeq]);
  const write = (next: string) => {
    replace.current = false;
    setText(next);
    onDraft(next);
  };
  const press = (key: string) => write(((replace.current ? '' : text) + key).slice(0, CALLER_DRAFT_MAX));
  return (
    <form
      className="caller__form"
      data-testid="caller-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ kind: 'text', text });
      }}
    >
      {/* 右の列: 入力欄・BUST・GAME SHOT（残り点の段階は確定した獲得点）・確定 */}
      <div className="caller__side">
        <label className="caller__number">
          <span className="visually-hidden">
            {stage === 'remaining' ? `残り（0〜${ANSWER_RANGE.remaining}）` : `獲得点（0〜${ANSWER_RANGE.score}）`}
          </span>
          <input
            ref={inputRef}
            type="text"
            // OS のキーボードは出さない（盤面と残り点を隠すため）。打つのは左のテンキー。物理キーボードはそのまま使える。
            inputMode="none"
            autoComplete="off"
            maxLength={CALLER_DRAFT_MAX}
            placeholder={stage === 'remaining' ? '残り点' : '獲得点'}
            value={text}
            disabled={!enabled}
            data-testid="caller-input"
            onChange={(event) => write(event.target.value)}
          />
        </label>
        {stage === 'remaining' ? (
          <p className="caller__fixed" data-testid="caller-score-fixed">
            獲得点 {scoreFixed} ✓
          </p>
        ) : (
          <div className="caller__special">
            <button type="button" disabled={!enabled} data-testid="caller-bust" onClick={() => onSubmit({ kind: 'bust' })}>
              BUST
            </button>
            <button type="button" disabled={!enabled} data-testid="caller-game-shot" onClick={() => onSubmit({ kind: 'game-shot' })}>
              GAME SHOT
            </button>
          </div>
        )}
        <button type="submit" className="caller__primary" disabled={!enabled} data-testid="caller-submit">
          確定
        </button>
      </div>
      {/* 並びは端末の数字キーボードと同じ。mousedown を止めて、フォーカスを入力欄に残す（後の Enter が同じ数字の押し直しにならないように） */}
      <div className="caller__keypad" role="group" aria-label="テンキー" data-testid="caller-keypad" onMouseDown={(event) => event.preventDefault()}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0'].map((key) =>
          key === '' ? (
            <span key="blank" aria-hidden="true" />
          ) : (
            <button key={key} type="button" disabled={!enabled} data-testid={`caller-key-${key}`} onClick={() => press(key)}>
              {key}
            </button>
          ),
        )}
        <button type="button" disabled={!enabled} aria-label="1 文字消す" data-testid="caller-key-back" onClick={() => write(replace.current ? '' : text.slice(0, -1))}>
          ⌫
        </button>
      </div>
    </form>
  );
}

function CallerResult({
  controller,
  onSettings,
  onRestart,
}: {
  readonly controller: CallerController;
  readonly onSettings: () => void;
  readonly onRestart: (settings: CallerSettings) => void;
}) {
  const { session, records, busy, unsaved } = useSyncExternalStore(controller.subscribe, controller.getState);
  const s = session!;
  const players = s.settings.players;
  const aborted = s.status === 'aborted';
  return (
    <div className="caller__overlay caller__result" data-testid="caller-result" role="dialog" aria-modal="false" aria-label="練習の結果">
      <p className="caller__overlay-title">
        {aborted ? '練習を中止しました' : players === 2 ? `${playerName(players, s.match.matchWinner ?? 0)} の勝ち` : 'GAME SHOT'}
      </p>
      {players === 2 && <p>Leg {s.called.legWins.join(' − ')}</p>}
      {unsaved && (
        <p className="caller__warning" data-testid="caller-result-unsaved">
          保存せずに続けた練習のため、この結果は履歴に残りません。この画面を閉じる・更新する・読み込み直すと結果は失われ、
          保存先には最後に保存できた時点の練習が残ります。
        </p>
      )}
      <CallerResultDetails settings={s.settings} records={records} />
      {busy && (
        <p role="status" data-testid="caller-result-saving">
          結果を保存しています…
        </p>
      )}
      <div className="caller__overlay-actions">
        <button type="button" className="caller__primary" autoFocus disabled={busy} data-testid="caller-restart" onClick={() => onRestart(s.settings)}>
          同じ設定で新しく始める
        </button>
        <button type="button" disabled={busy} data-testid="caller-result-settings" onClick={onSettings}>
          設定に戻る
        </button>
      </div>
    </div>
  );
}
