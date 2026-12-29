import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AimAreaCard } from '../components/AimAreaCard';
import { Dartboard } from '../components/Dartboard';
import { RouteCard } from '../components/RouteCard';
import { StatusBar } from '../components/StatusBar';
import { Accordion } from '../components/ui/Accordion';
import { Meter, RingGauge, StackedBar } from '../components/ui/Infographic';
import { RollingNumber } from '../components/ui/Kinetic';
import { ConfirmDialog } from '../components/ui/Modal';
import { announce } from '../components/liveAnnouncement';
import { RadioGroup } from '../components/ui/RadioGroup';
import { Select } from '../components/ui/Select';
import { findDart, requireDart, type Dart, displayDartId } from '../domain/dart';
import { MAX_CHECKOUT, MAX_SETUP_REMAINING } from '../domain/checkoutRules';
import {
  DEFAULT_TRAINING_SETTINGS,
  canGenerateQuestions,
  normalizeTrainingSettings,
  type TrainingMode,
  type TrainingQuestion,
  type TrainingSettings,
} from '../engine/training/questions';
import { SAMPLER_VERSION } from '../engine/training/model';
import { generateQuestions, recentTailOf } from '../engine/training/sampling';
import { gradeAnswer, type GradeResult } from '../engine/training/grade';
import { buildFeedback, type TrainingFeedback } from '../engine/training/feedback';
import { requiresTripleAdjustment } from '../engine/training/setupQuestions';
import { analyzeAimArea } from '../engine/aimArea/aimArea';
import { trainingCategoryLabel } from '../data/trainingCategoryLabels';
import { LEAVE_TIER_LABEL } from '../data/leaveTierLabels';
import {
  appendRecord,
  clearHistory,
  computeStats,
  isHistoryUnsaved,
  loadHistory,
  reviewTargetsOf,
  type TrainingHistory,
  type TrainingRecord,
} from '../storage/trainingHistory';
import {
  clearTrainingSession,
  loadTrainingSession,
  saveTrainingSession,
  type SavedTrainingSession,
  type TrainingChunk,
} from '../storage/sessionResume';
import './TrainingPage.css';

const MODE_LABEL: Record<TrainingMode, string> = {
  checkout: 'CHECKOUT',
  setup: 'SETUP',
  recovery: 'RECOVERY',
  mixed: 'MIXED',
};

const COUNT_OPTIONS: ReadonlyArray<{ label: string; value: number | null }> = [
  { label: '10問', value: 10 },
  { label: '30問', value: 30 },
  { label: '無限', value: null },
];

const TIME_OPTIONS: ReadonlyArray<{ label: string; value: number | null }> = [
  { label: 'なし', value: null },
  { label: '15秒', value: 15 },
  { label: '30秒', value: 30 },
];

/**
 * 出題範囲のプリセット（プルダウン）。数値の欄へ打ち込む手間を省くためだけの入力補助で、
 * 選んだ値はそのまま下の最小値・最大値の欄へ入る（出題の作り方は変えない）。
 */
interface RangePreset {
  readonly value: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
}

const CHECKOUT_PRESETS: readonly RangePreset[] = [
  { value: 'all', label: '全範囲', min: 2, max: MAX_CHECKOUT },
  { value: '2-40', label: '2〜40', min: 2, max: 40 },
  { value: '41-100', label: '41〜100', min: 41, max: 100 },
  { value: `101-${MAX_CHECKOUT}`, label: `101〜${MAX_CHECKOUT}`, min: 101, max: MAX_CHECKOUT },
];

const SETUP_PRESETS: readonly RangePreset[] = [
  { value: 'all', label: '全範囲', min: 171, max: MAX_SETUP_REMAINING },
  { value: '171-250', label: '171〜250', min: 171, max: 250 },
  { value: `251-${MAX_SETUP_REMAINING}`, label: `251〜${MAX_SETUP_REMAINING}`, min: 251, max: MAX_SETUP_REMAINING },
];

const CUSTOM_PRESET = 'custom';

function presetValueOf(presets: readonly RangePreset[], range: { min: number; max: number }): string {
  return presets.find((preset) => preset.min === range.min && preset.max === range.max)?.value ?? CUSTOM_PRESET;
}

function presetOptions(presets: readonly RangePreset[]) {
  return [
    ...presets.map((preset) => ({ value: preset.value, label: preset.label })),
    { value: CUSTOM_PRESET, label: 'カスタム' },
  ];
}

/** 推奨度の内訳の色（意味の token）。 */
const GRADE_SEGMENTS = [
  { key: 'S', label: 'S' },
  { key: 'A', label: 'A' },
  { key: 'B', label: 'B' },
  { key: 'C', label: 'C' },
  { key: 'invalid', label: '不成立' },
] as const;

interface SessionState {
  readonly questions: readonly TrainingQuestion[];
  readonly index: number;
  /**
   * このセッションを開始したときの設定のスナップショット。
   * 開始後に画面上の設定を編集しても、進行中のセッションは影響を受けない
   * （出題数・制限時間・追加生成のすべてでこちらを使う）。
   */
  readonly settings: TrainingSettings;
  /** 出題を作り直すための生成条件（一時保存・再開に使う）。 */
  readonly chunks: readonly TrainingChunk[];
  /**
   * 採点済みで再開した問題と、その途中経過の元の保存時刻。
   * 当時の採点の記録を探す基準なので、同じ問題のあいだは保存し直しても進めない。
   */
  readonly resumedAnswer?: { readonly index: number; readonly savedAt: number };
}

export interface TrainingPageProps {
  /** パンくずリストへ、いまの状況（「3 / 10 問目」）を知らせる。表示専用。 */
  readonly onContextChange?: (label: string | null) => void;
  /** 出題中かどうか（更新バナーが確認を出すため）。 */
  readonly onSessionActiveChange?: (active: boolean) => void;
}

/** いまの学習履歴から、次のまとまりの生成条件を決める。 */
function newChunk(count: number): TrainingChunk {
  return {
    seed: Date.now() % 2147483647,
    reviewTargets: reviewTargetsOf(computeStats(loadHistory())),
    count,
    sampler: SAMPLER_VERSION,
  };
}

/**
 * 出題列へ 1 まとまりを足す。開始・無限モードの追加・再開のすべてで使い、同じ条件からは同じ並びを作る。
 * 末尾 5 問を渡し、まとまりの境目で同じ問題や同じ種別が続かないようにする。
 */
function appendChunk(
  settings: TrainingSettings,
  questions: readonly TrainingQuestion[],
  chunk: TrainingChunk,
): TrainingQuestion[] {
  const more = generateQuestions({
    settings,
    ...chunk,
    recentHistory: recentTailOf(questions, 5),
    indexOffset: questions.length,
  });
  return [...questions, ...more];
}

/** 生成条件から、保存前と同じ出題列を作り直す（同じ seed からは同じ並びになる）。 */
function rebuildQuestions(
  settings: TrainingSettings,
  chunks: readonly TrainingChunk[],
): TrainingQuestion[] {
  return chunks.reduce<TrainingQuestion[]>(
    (questions, chunk) => appendChunk(settings, questions, chunk),
    [],
  );
}

/**
 * 出題範囲の数値の欄。打っている途中の空欄はそのまま見せ、設定は編集を始める前の値へ戻す。
 * 小数と逆順は、開始時に整数の min <= max へ揃える。
 */
function RangeInput(props: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onChange: (value: number) => void;
}) {
  const [edit, setEdit] = useState<{ readonly text: string; readonly before: number } | null>(null);
  return (
    <input
      type="number"
      inputMode="numeric"
      min={props.min}
      max={props.max}
      value={edit?.text ?? props.value}
      aria-label={props.label}
      onChange={(event) => {
        const text = event.target.value;
        const before = edit?.before ?? props.value;
        setEdit({ text, before });
        props.onChange(text === '' ? before : Number(text));
      }}
      onBlur={() => setEdit(null)}
    />
  );
}

/** 出題中の設定の 1 行要約。 */
function settingsSummaryOf(settings: TrainingSettings): string {
  const range =
    settings.mode === 'setup'
      ? `${settings.setupRange.min}〜${settings.setupRange.max}`
      : settings.mode === 'mixed'
        ? `${settings.checkoutRange.min}〜${settings.checkoutRange.max} / ${settings.setupRange.min}〜${settings.setupRange.max}`
        : `${settings.checkoutRange.min}〜${settings.checkoutRange.max}`;
  const count = settings.questionCount === null ? '無限' : `${settings.questionCount}問`;
  const time = settings.timeLimitSeconds === null ? '' : `・${settings.timeLimitSeconds}秒`;
  return `${MODE_LABEL[settings.mode]}・${range}・${count}${time}`;
}

const scrollBehavior = (): ScrollBehavior =>
  (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false) ? 'auto' : 'smooth';

/**
 * 採点済みの問題を再開したとき、回答したときの採点（学習履歴）と、いまの基準の採点が違うなら知らせる。
 * 途中経過には採点結果を保存していないので、更新で基準が変わると画面と履歴が食い違うため。
 *
 * 途中経過の保存（savedAt）より後の記録は、別の受験なので使わない。それより前にも同じ問題・同じ回答の
 * 記録があり、採点が 1 通りに決まらないときは、当時の採点を推測せず参考表示とだけ伝える。
 */
function regradedNoteOf(
  question: TrainingQuestion,
  answer: readonly string[],
  graded: GradeResult,
  savedAt: number,
): string | null {
  const records = loadHistory().records.filter(
    (item) =>
      item.at <= savedAt &&
      item.format === question.format &&
      item.problemKey === question.problemKey &&
      item.answer.join() === answer.join(),
  );
  const record = records[0];
  if (
    record === undefined ||
    records.some(
      (item) => item.learningCorrect !== record.learningCorrect || item.grade !== record.grade,
    )
  ) {
    return '回答したときの採点の記録を特定できないため、上の判定と下の結果は、いまの基準で採点し直した参考表示です。';
  }
  if (record.learningCorrect === graded.learningCorrect && record.grade === graded.grade) return null;
  return `回答したときの採点は「${record.learningCorrect ? '正解' : '不正解'}（推奨度 ${
    record.grade ?? '—'
  }）」で、学習履歴はそのまま残ります。上の判定と下の結果は、いまの基準で採点し直した参考表示です。`;
}

export function TrainingPage({ onContextChange, onSessionActiveChange }: TrainingPageProps = {}) {
  const [settings, setSettings] = useState<TrainingSettings>(DEFAULT_TRAINING_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [session, setSession] = useState<SessionState | null>(null);
  const [answer, setAnswer] = useState<Dart[]>([]);
  const [result, setResult] = useState<GradeResult | null>(null);
  const [feedback, setFeedback] = useState<TrainingFeedback | null>(null);
  const [regradedNote, setRegradedNote] = useState<string | null>(null);
  const [history, setHistory] = useState<TrainingHistory>(() => loadHistory());
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  /** 出題中に「設定を変えてやり直す」を押したときの確認。 */
  const [confirmRestart, setConfirmRestart] = useState(false);
  /** 前回の途中経過（開いたときに 1 度だけ読む）。 */
  const [resumable, setResumable] = useState<SavedTrainingSession | null>(() =>
    loadTrainingSession(),
  );
  const startedAt = useRef<number>(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const resultRef = useRef<HTMLElement | null>(null);
  /** 出題の先頭へ移動する予約（開始・次の問題・再開のとき）。 */
  const scrollToStage = useRef(false);

  const stats = useMemo(() => computeStats(history), [history]);
  const question = session ? (session.questions[session.index] ?? null) : null;
  /*
   * 回答後に添える「盤面の狙い方」（CHECKOUT / RECOVERY の 42 / 46 / 48 / 39 / 43 だけ）。
   * 出題・採点・履歴には関与しない読み取り専用の補足。
   */
  const aimArea = useMemo(() => {
    if (question === null || question.kind === 'setup') return null;
    const analysis = analyzeAimArea(question.currentRemaining, question.dartsAvailable);
    return analysis?.canFinishThisVisit ? analysis : null;
  }, [question]);

  /*
   * SETUP の回答は「どのナンバーを狙うか」なので、盤面の 62 セグメントではなく
   * 1 ナンバーぶんのウェッジをそのままタップさせる（v1.3.5）。
   * 内部では代表するセグメントを 1 つ持つ。
   *   - 1 投調整   … シングル面（S18 など）。実際の採点はウェッジ全体で行う
   *   - 1 投目の選択 … 得点用のトリプル（T19 など）
   */
  const usesNumberPicker =
    question?.format === 'setup-adjustment' || question?.format === 'setup-first-dart';
  const aimNumberPrefix = question?.format === 'setup-first-dart' ? 'T' : 'S';

  const startSession = useCallback((entered: TrainingSettings) => {
    const nextSettings = normalizeTrainingSettings(entered);
    setSettings(nextSettings);
    const chunk = newChunk(nextSettings.questionCount ?? 10);
    const questions = appendChunk(nextSettings, [], chunk);
    setSession({ questions, index: 0, settings: nextSettings, chunks: [chunk] });
    setResumable(null);
    scrollToStage.current = true;
    setAnswer([]);
    setResult(null);
    setFeedback(null);
    setRegradedNote(null);
    startedAt.current = performance.now();
    setRemainingSeconds(nextSettings.timeLimitSeconds);
  }, []);

  const submit = useCallback(() => {
    if (!question || result !== null) return;
    const graded = gradeAnswer(question, answer);
    setResult(graded);
    setFeedback(buildFeedback(question, answer, graded));
    const record: TrainingRecord = {
      id: `${question.id}-${Date.now()}`,
      at: Date.now(),
      kind: question.kind,
      format: question.format,
      problemKey: question.problemKey,
      difficulty: question.difficulty,
      primaryCategory: question.primaryCategory,
      learningTags: question.learningTags,
      startRemaining: question.startRemaining,
      currentRemaining: question.currentRemaining,
      contextualThrows: question.contextualThrows,
      dartsAvailable: question.dartsAvailable,
      answer: answer.map((dart) => dart.id),
      ruleValid: graded.ruleValid,
      learningCorrect: graded.learningCorrect,
      grade: graded.grade,
      failureCode: graded.failureCode,
      finishDouble: graded.finishDouble,
      elapsedMs: Math.round(performance.now() - startedAt.current),
    };
    setHistory(appendRecord(record));
  }, [question, answer, result]);

  /** 時間切れのときに呼ぶ、いまの回答での採点（回答が変わるたびに 1 秒の刻みを数え直さないため、ref で持つ）。 */
  const submitRef = useRef(submit);
  useEffect(() => {
    submitRef.current = submit;
  }, [submit]);

  /**
   * 制限時間のカウントダウン。0 になった時点の回答で自動確定する。
   * 状態更新はタイマーのコールバック内で行い、effect 本体からは呼ばない。
   */
  useEffect(() => {
    if (remainingSeconds === null || remainingSeconds <= 0) return;
    if (result !== null || question === null) return;
    const timer = window.setTimeout(() => {
      if (remainingSeconds <= 1) {
        setRemainingSeconds(0);
        submitRef.current();
      } else {
        setRemainingSeconds(remainingSeconds - 1);
      }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [remainingSeconds, result, question]);

  const goNext = useCallback(() => {
    setSession((current) => {
      if (!current) return current;
      const nextIndex = current.index + 1;
      if (nextIndex < current.questions.length) return { ...current, index: nextIndex };
      // 無限モードでは追加生成する（開始時の設定で生成する）。
      if (current.settings.questionCount === null) {
        const chunk = newChunk(10);
        return {
          ...current,
          questions: appendChunk(current.settings, current.questions, chunk),
          index: nextIndex,
          chunks: [...current.chunks, chunk],
        };
      }
      return { ...current, index: nextIndex };
    });
    setAnswer([]);
    setResult(null);
    setFeedback(null);
    setRegradedNote(null);
    startedAt.current = performance.now();
    setRemainingSeconds(session?.settings.timeLimitSeconds ?? null);
    scrollToStage.current = true;
  }, [session]);

  /**
   * 前回の途中経過から再開する。出題は保存した生成条件から作り直し、
   * 採点済みだった問題は結果だけを出し直す（学習履歴へは二重に記録しない）。
   * 作り直せないデータは捨てる。
   */
  const resumeSession = useCallback(() => {
    const saved = resumable;
    setResumable(null);
    if (saved === null) return;
    try {
      const questions = rebuildQuestions(saved.settings, saved.chunks);
      const current = questions[saved.index];
      const darts = saved.answer.map((id) => findDart(id));
      if (current === undefined || darts.some((dart) => dart === undefined)) {
        clearTrainingSession();
        return;
      }
      const answerDarts = darts as Dart[];
      setSettings(saved.settings);
      setSession({
        questions,
        index: saved.index,
        settings: saved.settings,
        chunks: saved.chunks,
        resumedAnswer: saved.answered ? { index: saved.index, savedAt: saved.savedAt } : undefined,
      });
      setAnswer(answerDarts);
      if (saved.answered) {
        const graded = gradeAnswer(current, answerDarts);
        setResult(graded);
        setFeedback(buildFeedback(current, answerDarts, graded));
        setRegradedNote(regradedNoteOf(current, saved.answer, graded, saved.savedAt));
      } else {
        setResult(null);
        setFeedback(null);
      }
      startedAt.current = performance.now();
      setRemainingSeconds(saved.remainingSeconds);
      scrollToStage.current = true;
    } catch {
      clearTrainingSession();
    }
  }, [resumable]);

  const discardResumable = useCallback(() => {
    setResumable(null);
    clearTrainingSession();
  }, []);

  const finished = session !== null && question === null && session.questions.length > 0;

  /*
   * 出題中は途中経過を一時保存する（「戻る」や更新で消えないように）。
   * 終わった・やめたセッションは保存から消す。
   */
  useEffect(() => {
    if (session === null) return;
    if (question === null) {
      clearTrainingSession();
      return;
    }
    saveTrainingSession(
      {
        settings: session.settings,
        chunks: session.chunks,
        index: session.index,
        answer: answer.map((dart) => dart.id),
        answered: result !== null,
        remainingSeconds,
      },
      session.resumedAnswer?.index === session.index ? session.resumedAnswer.savedAt : undefined,
    );
  }, [session, question, answer, result, remainingSeconds]);

  const active = question !== null;
  useEffect(() => {
    onSessionActiveChange?.(active);
  }, [active, onSessionActiveChange]);
  useEffect(() => () => onSessionActiveChange?.(false), [onSessionActiveChange]);

  /* 出題の先頭（StatusBar）へ移動する。開始・次の問題・再開のとき。 */
  useEffect(() => {
    if (!scrollToStage.current || question === null) return;
    scrollToStage.current = false;
    stageRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  }, [question]);

  /* 回答したら判定へ移動し、判定を読み上げる（2026-11-01 監査 D-M5）。 */
  useEffect(() => {
    if (feedback !== null) announce(`${feedback.verdictJa}${regradedNote ?? ''}`);
  }, [feedback, regradedNote]);
  useEffect(() => {
    if (result === null) return;
    resultRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  }, [result]);
  // 出題できない設定（例: RECOVERY で 2〜3 の範囲）を、開始前に伝える。
  const unusableSettings = !canGenerateQuestions(settings);
  const emptySession = session !== null && session.questions.length === 0;

  const contextLabel =
    session === null || question === null
      ? finished
        ? '完了'
        : null
      : session.settings.questionCount === null
        ? `${session.index + 1} 問目`
        : `${session.index + 1} / ${session.settings.questionCount} 問目`;
  useEffect(() => {
    onContextChange?.(contextLabel);
  }, [contextLabel, onContextChange]);
  useEffect(() => () => onContextChange?.(null), [onContextChange]);

  return (
    <div className="training">
      <h1 className="visually-hidden">TRAINING</h1>
      {resumable !== null && session === null && (
        <section className="training__resume" data-testid="training-resume" aria-label="前回の続き">
          <p className="training__resume-text">
            前回のトレーニングの続きがあります（{settingsSummaryOf(resumable.settings)}・
            {resumable.index + 1} 問目）。
          </p>
          <div className="training__resume-actions">
            <button
              type="button"
              className="training__resume-apply"
              data-testid="training-resume-apply"
              onClick={resumeSession}
            >
              続きから再開する
            </button>
            <button
              type="button"
              className="training__resume-discard"
              data-testid="training-resume-discard"
              onClick={discardResumable}
            >
              破棄する
            </button>
          </div>
        </section>
      )}

      {active && session !== null ? (
        /*
         * 出題中は設定パネルを 1 行の要約にたたむ（360 × 780 で問題・盤面・回答欄を 1 画面に収める）。
         * やり直しは控えめなボタンにし、押したら確認を出す（押し間違いでセッションを失わない）。
         */
        <section
          className="training__summary"
          data-testid="training-settings-summary"
          aria-label="トレーニング設定"
        >
          <p className="training__summary-text">{settingsSummaryOf(session.settings)}</p>
          <button
            type="button"
            className="training__summary-restart"
            data-testid="training-restart"
            onClick={() => setConfirmRestart(true)}
          >
            設定を変えてやり直す
          </button>
        </section>
      ) : (
      <section className="training__setup" aria-label="トレーニング設定">
        <div className="training__modes" role="group" aria-label="モード">
          {(Object.keys(MODE_LABEL) as TrainingMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              data-testid={`training-mode-${mode}`}
              aria-pressed={settings.mode === mode}
              onClick={() => setSettings((value) => ({ ...value, mode }))}
            >
              {MODE_LABEL[mode]}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="training__settings-toggle"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen((value) => !value)}
        >
          {settingsOpen ? '詳細設定を閉じる' : '詳細設定'}
        </button>

        {settingsOpen && (
          <div className="training__settings" data-testid="training-settings">
            <div className="training__presets">
              <Select
                label="CHECKOUT の範囲"
                testId="training-checkout-preset"
                value={presetValueOf(CHECKOUT_PRESETS, settings.checkoutRange)}
                options={presetOptions(CHECKOUT_PRESETS)}
                onChange={(value) => {
                  const preset = CHECKOUT_PRESETS.find((item) => item.value === value);
                  if (preset === undefined) return;
                  setSettings((current) => ({
                    ...current,
                    checkoutRange: { min: preset.min, max: preset.max },
                  }));
                }}
              />
              <Select
                label="SETUP の範囲"
                testId="training-setup-preset"
                value={presetValueOf(SETUP_PRESETS, settings.setupRange)}
                options={presetOptions(SETUP_PRESETS)}
                onChange={(value) => {
                  const preset = SETUP_PRESETS.find((item) => item.value === value);
                  if (preset === undefined) return;
                  setSettings((current) => ({
                    ...current,
                    setupRange: { min: preset.min, max: preset.max },
                  }));
                }}
              />
            </div>

            <label>
              <span>CHECKOUT 出題範囲</span>
              <span className="training__range">
                <RangeInput
                  label="CHECKOUT 最小値"
                  min={2}
                  max={MAX_CHECKOUT}
                  value={settings.checkoutRange.min}
                  onChange={(min) =>
                    setSettings((value) => ({ ...value, checkoutRange: { ...value.checkoutRange, min } }))
                  }
                />
                <span aria-hidden="true">〜</span>
                <RangeInput
                  label="CHECKOUT 最大値"
                  min={2}
                  max={MAX_CHECKOUT}
                  value={settings.checkoutRange.max}
                  onChange={(max) =>
                    setSettings((value) => ({ ...value, checkoutRange: { ...value.checkoutRange, max } }))
                  }
                />
              </span>
            </label>

            <label>
              <span>SETUP 出題範囲</span>
              <span className="training__range">
                <RangeInput
                  label="SETUP 最小値"
                  min={171}
                  max={MAX_SETUP_REMAINING}
                  value={settings.setupRange.min}
                  onChange={(min) =>
                    setSettings((value) => ({ ...value, setupRange: { ...value.setupRange, min } }))
                  }
                />
                <span aria-hidden="true">〜</span>
                <RangeInput
                  label="SETUP 最大値"
                  min={171}
                  max={MAX_SETUP_REMAINING}
                  value={settings.setupRange.max}
                  onChange={(max) =>
                    setSettings((value) => ({ ...value, setupRange: { ...value.setupRange, max } }))
                  }
                />
              </span>
            </label>

            <RadioGroup<number | null>
              legend="出題数"
              className="training__radio"
              testId="training-count"
              value={settings.questionCount}
              options={COUNT_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
              onChange={(questionCount) => setSettings((value) => ({ ...value, questionCount }))}
            />

            <RadioGroup<number | null>
              legend="制限時間"
              className="training__radio"
              testId="training-time"
              value={settings.timeLimitSeconds}
              options={TIME_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
              onChange={(timeLimitSeconds) => setSettings((value) => ({ ...value, timeLimitSeconds }))}
            />

            <label className="training__checkbox">
              <input
                type="checkbox"
                checked={settings.reviewWeakFirst}
                onChange={(event) =>
                  setSettings((value) => ({ ...value, reviewWeakFirst: event.target.checked }))
                }
              />
              <span>苦手・間違えた問題を重点的に出題する</span>
            </label>
          </div>
        )}

        {unusableSettings && (
          <p className="training__unusable" data-testid="training-unusable" role="alert">
            この設定では出題できる問題がありません。出題範囲を広げてください。
          </p>
        )}

        <button
          type="button"
          className="training__start"
          data-testid="start-training"
          onClick={() => startSession(settings)}
          disabled={unusableSettings}
        >
          {session === null ? 'トレーニングを始める' : 'この設定でもう一度始める'}
        </button>
      </section>
      )}

      <ConfirmDialog
        open={confirmRestart}
        title="いまのトレーニングを終了しますか？"
        confirmLabel="終了して設定に戻る"
        onConfirm={() => {
          setConfirmRestart(false);
          setSession(null);
          setAnswer([]);
          setResult(null);
          setFeedback(null);
          setRemainingSeconds(null);
          clearTrainingSession();
        }}
        onCancel={() => setConfirmRestart(false)}
        testId="training-restart-confirm"
      >
        <p>ここまでに回答した問題は、学習履歴に残っています。</p>
      </ConfirmDialog>

      {question && (
        /*
         * 出題中のまとまり。狭い画面では上から順に、広い画面では盤面を左、
         * 状況・回答・採点を右に置く（TrainingPage.css）。DOM の順序は変えない。
         */
        <div className="training__stage" ref={stageRef}>
          <StatusBar
            remaining={question.currentRemaining}
            dartsLeft={question.visitDartsAvailable}
            note={question.promptJa}
          />

          <div className="training__meta-row">
          {question.format === 'setup-first-dart' && (
            <p
              className="training__format-note"
              data-testid="training-first-dart-note"
            >
              SETUP / FIRST DART — 1 投目のナンバー
            </p>
          )}

          {question.format === 'setup-adjustment' && (
            <p
              className="training__format-note"
              data-testid="training-adjustment-note"
            >
              SETUP / LAST DART — 最後の 1 投のナンバー
            </p>
          )}

          <p className="training__progress" data-testid="training-progress">
            {session!.settings.questionCount === null
              ? `${session!.index + 1} 問目`
              : `${session!.index + 1} / ${session!.settings.questionCount} 問目`}
          </p>
          </div>

          {question.contextualThrows.length > 0 && (
            <section
              className="training__context"
              data-testid="training-context"
              aria-label="ここまでの状況"
            >
              <dl>
                <div>
                  <dt>開始</dt>
                  <dd data-testid="training-context-start">{question.startRemaining}</dd>
                </div>
                <div>
                  <dt>ここまで</dt>
                  <dd data-testid="training-context-throws">
                    {question.contextualThrows.map((item) => displayDartId(item.actualDartId)).join(' → ')}
                  </dd>
                </div>
                <div>
                  <dt>現在</dt>
                  <dd data-testid="training-context-current">{question.currentRemaining}</dd>
                </div>
                <div>
                  <dt>残り</dt>
                  <dd data-testid="training-context-darts">{question.dartsAvailable} 投</dd>
                </div>
              </dl>
              <p className="training__context-note">
                ここまでの結果は「実際に入った的」です。回答ではありません。
              </p>
            </section>
          )}

          {remainingSeconds !== null && (
            <p className="training__timer" data-testid="training-timer" role="timer">
              残り {Math.max(remainingSeconds, 0)} 秒
            </p>
          )}


          <div className="training__board">
            {usesNumberPicker ? (
              <Dartboard
                wedgeSelection={{
                  selected: answer[0]?.baseNumber ?? null,
                  onSelect: (aimNumber) => {
                    if (result !== null) return;
                    setAnswer([requireDart(`${aimNumberPrefix}${aimNumber}`)]);
                  },
                  ariaLabelOf: (aimNumber) => `${aimNumber} を狙う`,
                }}
                disabled={result !== null}
                disabledReason="採点済みです。"
                ariaLabel="ダーツボード。狙うナンバーのエリアを 1 つ選んでください。"
              />
            ) : (
              <Dartboard
                onSelect={(segment) => {
                  if (result !== null) return;
                  if (answer.length >= question.dartsAvailable) return;
                  setAnswer((current) => [...current, segment.dart]);
                }}
                /*
                  採点後は、おすすめのルートを番号札つきで描き、自分の回答を点線の枠で重ねる。
                  盤面は薄くしない（見比べるため。2026-11-01 監査 4-8）。
                */
                highlightedDartIds={
                  feedback !== null && feedback.recommendedDartIds.length > 0
                    ? feedback.recommendedDartIds
                    : answer.map((dart) => dart.id)
                }
                answerDartIds={feedback !== null ? answer.map((dart) => dart.id) : undefined}
                dimWhenDisabled={result === null}
                disabled={result !== null || answer.length >= question.dartsAvailable}
                disabledReason={
                  result !== null ? '採点済みです。' : '本数を使い切りました。回答するか、戻してください。'
                }
                ariaLabel="ダーツボード。狙う場所を順に選んでください。"
              />
            )}
          </div>

          <ol className="training__answer" aria-label="あなたの回答">
            {Array.from({ length: question.dartsAvailable }, (_, index) => (
              <li key={index} data-testid={`answer-${index}`}>
                {usesNumberPicker
                  ? (answer[index]?.baseNumber ?? '—')
                  : answer[index] ? displayDartId(answer[index].id) : '—'}
              </li>
            ))}
          </ol>

          <div className="training__actions">
            <button
              type="button"
              data-testid="training-undo"
              onClick={() => setAnswer((current) => current.slice(0, -1))}
              disabled={answer.length === 0 || result !== null}
            >
              1投戻す
            </button>
            {/*
              「次の問題」は採点結果の直下だけに置く（v1.2）。
              回答前から押せる場所に同じボタンがあると、結果を読み終えたあとに
              どちらを押すのか迷ううえ、上下に離れた 2 か所を探すことになる。
            */}
            <button
              type="button"
              className="training__submit"
              data-testid="training-submit"
              onClick={submit}
              disabled={result !== null || answer.length === 0}
            >
              回答する
            </button>
          </div>

          {/*
            答え方の説明は回答欄の下へ置く（360 × 780 で問題・盤面・回答欄を 1 画面に収めるため。
            2026-11-01 監査 U-H4）。
          */}
          <p className="training__hint">
            {question.format === 'setup-first-dart'
              ? '1 投目に狙うナンバーのエリアをタップしてください。狙いどおりトリプルに入った場合と、同じナンバーのシングルへ落ちた場合の両方で採点します。'
              : question.format === 'setup-adjustment'
                ? requiresTripleAdjustment(question.currentRemaining)
                  ? '最後の 1 投で狙うナンバーのエリアをタップしてください。この問題は、トリプルに入った場合で採点します。'
                  : '最後の 1 投で狙うナンバーのエリアをタップしてください。トリプルに入った場合と、シングルに入った場合の両方で採点します。'
                : '狙う場所を順にタップしてください（「そこへ刺さった」ではなく「そこを狙う」という回答です）。'}
          </p>


          {result && feedback && (
            <section
              className="training__result"
              data-testid="training-result"
              ref={resultRef}
            >
              {/* 1. 判定 */}
              <p
                className={`training__verdict training__verdict--${
                  feedback.learningCorrect ? 'ok' : 'ng'
                }`}
                data-testid="training-verdict"
              >
                {feedback.verdictJa}
              </p>
              {regradedNote !== null && (
                <p className="training__difference" data-testid="training-regraded">
                  {regradedNote}
                </p>
              )}

              {/* 2. あなたの回答 / 3. その結果 */}
              <div className="training__compare">
                <div className="training__compare-item" data-testid="training-your-answer">
                  <span className="training__compare-label">あなたの回答</span>
                  <span className="training__compare-route">{feedback.answerText}</span>
                  <span className="training__compare-outcome">{feedback.answerOutcomeJa}</span>
                </div>

                {/* 4. おすすめ回答 / 5. その結果 */}
                <div className="training__compare-item" data-testid="training-recommended">
                  <span className="training__compare-label">おすすめ</span>
                  <span className="training__compare-route">{feedback.recommendedText}</span>
                  <span className="training__compare-outcome">
                    {feedback.recommendedOutcomeJa}
                  </span>
                </div>
              </div>

              {/* 6. 違いの理由 */}
              <p className="training__difference" data-testid="training-difference">
                {feedback.differenceJa}
              </p>

              {/* 7. 他の成立回答（必要な場合のみ） */}
              {feedback.alternativeTexts.length > 0 && (
                <details className="training__alternatives" data-testid="training-alternatives">
                  <summary>他にも成立する回答</summary>
                  <ul>
                    {feedback.alternativeTexts.map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ul>
                </details>
              )}

              {aimArea && question && (
                <AimAreaCard key={question.id} analysis={aimArea} testId="training-aim-area" />
              )}

              {result.checkoutEvaluation && (
                <RouteCard
                  testId="training-answer-route"
                  badge="あなたの回答"
                  grade={result.checkoutEvaluation.grade}
                  dartIds={result.checkoutEvaluation.darts.map((dart) => dart.id)}
                  reasons={result.checkoutEvaluation.reasons.map((reason) => ({ ...reason }))}
                />
              )}
              {result.setupEvaluation && (
                <RouteCard
                  testId="training-answer-route"
                  badge={
                    question.format === 'setup-adjustment'
                      ? `${result.setupEvaluation.darts[0].baseNumber} の推奨度`
                      : 'あなたの回答'
                  }
                  // 1 投調整の推奨度はナンバー全体の採点。着弾の条件は得点・残り（meta）の側に付ける。
                  grade={
                    question.format === 'setup-adjustment' && result.grade !== null
                      ? result.grade
                      : result.setupEvaluation.grade
                  }
                  dartIds={result.setupEvaluation.darts.map((dart) => dart.id)}
                  meta={`${
                    question.format !== 'setup-adjustment'
                      ? ''
                      : result.assumesTriple === true
                        ? 'トリプルに入った場合: '
                        : 'シングルに入った場合: '
                  }取得 ${result.setupEvaluation.scored} 点 → 残り ${result.setupEvaluation.leave}（${
                    LEAVE_TIER_LABEL[result.setupEvaluation.leaveTier]
                  }）`}
                  reasons={result.setupEvaluation.reasons.map((reason) => ({ ...reason }))}
                />
              )}

              {result.bestCheckout && result.bestCheckout.key !== result.checkoutEvaluation?.key && (
                <RouteCard
                  testId="training-best-route"
                  badge="おすすめの理由"
                  isStandard={result.bestCheckout.isStandard}
                  grade={result.bestCheckout.grade}
                  dartIds={result.bestCheckout.darts.map((dart) => dart.id)}
                  reasons={result.bestCheckout.reasons.map((reason) => ({ ...reason }))}
                />
              )}
              {/* 1 投調整で答えるのは番号なので、同じ番号なら着弾の面（S / T）が違ってもカードを重ねない。 */}
              {result.bestSetup &&
                result.bestSetup.key !== result.setupEvaluation?.key &&
                !(
                  question.format === 'setup-adjustment' &&
                  result.bestSetup.darts[0].baseNumber === result.setupEvaluation?.darts[0].baseNumber
                ) && (
                <RouteCard
                  testId="training-best-route"
                  badge={
                    question.format === 'setup-adjustment' &&
                    result.bestSetup.darts[0].kind === 'triple'
                      ? 'おすすめの理由（トリプルに入った場合）'
                      : 'おすすめの理由'
                  }
                  grade={result.bestSetup.grade}
                  dartIds={result.bestSetup.darts.map((dart) => dart.id)}
                  meta={`取得 ${result.bestSetup.scored} 点 → 残り ${result.bestSetup.leave}`}
                  reasons={result.bestSetup.reasons.map((reason) => ({ ...reason }))}
                />
              )}
            </section>
          )}

          {/* 結果を読み終えた位置から、探さずに次へ進める。 */}
          {result && (
            <button
              type="button"
              className="training__next"
              data-testid="training-next"
              onClick={goNext}
            >
              次の問題
            </button>
          )}
        </div>
      )}

      {finished && (
        <p className="training__finished" data-testid="training-finished">
          このセットは終わりです。おつかれさまでした。
        </p>
      )}

      {emptySession && (
        <p className="training__finished" data-testid="training-empty-session" role="alert">
          この設定では出題できる問題がありませんでした。出題範囲を広げてから、もう一度始めてください。
        </p>
      )}

      <section className="training__stats" aria-label="学習履歴">
        <h2>学習履歴</h2>
        {/*
          正答率は輪で、内訳は帯で見せる（インフォグラフィック）。
          図は飾りとして読み上げから外し、同じ数値を下の一覧に文字で置く。
        */}
        <div className="training__overview">
          <RingGauge value={stats.accuracy} caption="正答率" testId="training-accuracy-ring">
            <span className="training__ring-value" aria-hidden="true">
              <RollingNumber value={Math.round(stats.accuracy * 100)} />
              <small>%</small>
            </span>
          </RingGauge>
          <dl data-testid="training-stats">
            <div>
              <dt>回答数</dt>
              <dd data-testid="stat-attempts">{stats.attempts}</dd>
            </div>
            <div>
              <dt>正答率</dt>
              <dd data-testid="stat-accuracy">{Math.round(stats.accuracy * 100)}%</dd>
            </div>
            <div>
              <dt>平均回答時間</dt>
              <dd>{(stats.averageMs / 1000).toFixed(1)} 秒</dd>
            </div>
            <div>
              <dt>連続正解</dt>
              <dd>
                {stats.currentStreak}（最高 {stats.bestStreak}）
              </dd>
            </div>
            <div>
              <dt>非推奨ルート選択</dt>
              <dd>{stats.discouragedChoices} 回</dd>
            </div>
          </dl>
        </div>

        {stats.attempts > 0 && (
          <div className="training__grade-mix">
            <h3 className="training__subheading">回答の推奨度</h3>
            <StackedBar
              testId="training-grade-bar"
              segments={GRADE_SEGMENTS.map((segment) => ({
                key: segment.key,
                label: segment.label,
                count: stats.byGrade[segment.key],
                tone: segment.key,
              }))}
            />
          </div>
        )}

        {stats.weakScores.length > 0 && (
          <p className="training__weak">
            苦手スコア: {stats.weakScores.slice(0, 8).join(', ')}
          </p>
        )}

        {/* 内訳の表は、見たいものだけを開くアコーディオンにまとめる（最初の 1 つは開いておく）。 */}
        {(stats.byCategory.length > 0 || stats.byScoreBand.length > 0 || stats.byFinishDouble.length > 0) && (
          <Accordion
            className="training__breakdown"
            testId="training-breakdown"
            headingLevel={3}
            defaultOpenIds={['category']}
            items={[
              ...(stats.byCategory.length > 0
                ? [
                    {
                      id: 'category',
                      title: '学習カテゴリ別',
                      meta: `${stats.byCategory.length} 項目`,
                      content: (
                        <BreakdownTable
                          testId="training-by-category"
                          caption="学習カテゴリ別"
                          keyHeader="カテゴリ"
                          rows={stats.byCategory.map((item) => ({
                            key: item.key,
                            label: trainingCategoryLabel(item.key),
                            attempts: item.attempts,
                            accuracy: item.accuracy,
                          }))}
                        />
                      ),
                    },
                  ]
                : []),
              ...(stats.byScoreBand.length > 0
                ? [
                    {
                      id: 'band',
                      title: 'スコア帯別',
                      meta: `${stats.byScoreBand.length} 帯`,
                      content: (
                        <BreakdownTable
                          caption="スコア帯別"
                          keyHeader="帯"
                          rows={stats.byScoreBand.map((item) => ({
                            key: item.key,
                            label: item.key,
                            attempts: item.attempts,
                            accuracy: item.accuracy,
                          }))}
                        />
                      ),
                    },
                  ]
                : []),
              ...(stats.byFinishDouble.length > 0
                ? [
                    {
                      id: 'double',
                      title: '上がりダブル別',
                      meta: `${stats.byFinishDouble.length} 種`,
                      content: (
                        <BreakdownTable
                          caption="上がりダブル別"
                          keyHeader="ダブル"
                          rows={stats.byFinishDouble.map((item) => ({
                            key: item.key,
                            label: displayDartId(item.key),
                            attempts: item.attempts,
                            accuracy: item.accuracy,
                          }))}
                        />
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}

        {isHistoryUnsaved() && (
          <p className="training__migration" role="status" data-testid="training-history-unsaved">
            学習履歴の変更をこの端末に保存できませんでした。変更はアプリを開いている間だけ有効です。
          </p>
        )}
        {stats.migrationSkippedCount > 0 && (
          <p className="training__migration" data-testid="training-migration-skipped">
            読み取れなかった古い記録 {stats.migrationSkippedCount} 件は、正答率の集計から除いています。
          </p>
        )}

        <button
          type="button"
          className="training__clear"
          data-testid="clear-history"
          disabled={stats.attempts === 0 && stats.migrationSkippedCount === 0 && !isHistoryUnsaved()}
          onClick={() => setConfirmClear(true)}
        >
          学習履歴を消去
        </button>

        <ConfirmDialog
          open={confirmClear}
          title="学習履歴を消去しますか？"
          confirmLabel="消去する"
          tone="danger"
          testId="confirm-clear-history"
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => {
            clearHistory();
            setHistory(loadHistory());
            setConfirmClear(false);
          }}
        >
          <p>
            回答 {stats.attempts} 件の記録と、苦手問題の重点出題に使う情報を消去します。
            この操作は取り消せません。
          </p>
        </ConfirmDialog>
      </section>
    </div>
  );
}

interface BreakdownRow {
  readonly key: string;
  readonly label: string;
  readonly attempts: number;
  readonly accuracy: number;
}

/** 内訳の表。正答率の列に、同じ値の横棒を添える。 */
function BreakdownTable({
  caption,
  keyHeader,
  rows,
  testId,
}: {
  readonly caption: string;
  readonly keyHeader: string;
  readonly rows: readonly BreakdownRow[];
  readonly testId?: string;
}) {
  return (
    <table className="training__table" data-testid={testId}>
      <caption className="visually-hidden">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">{keyHeader}</th>
          <th scope="col">回答</th>
          <th scope="col">正答率</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={row.key}>
            <th scope="row">{row.label}</th>
            <td>{row.attempts}</td>
            <td>
              <span className="training__accuracy-cell">
                <Meter value={row.accuracy} index={index} />
                <span>{Math.round(row.accuracy * 100)}%</span>
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
