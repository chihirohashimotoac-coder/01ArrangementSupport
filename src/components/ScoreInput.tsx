import { useId, useRef, useState, type Ref } from 'react';
import './ScoreInput.css';

export interface ScoreInputProps {
  /** 見出し（「残り点 LEFT」）。 */
  readonly label: string;
  /** 見出しの右に添える短い補足（「2〜170・この3投で上がる」）。 */
  readonly hint?: string;
  readonly min: number;
  readonly max: number;
  /** 未入力のときに出す入力例（「例 103」）。 */
  readonly placeholder?: string;
  /** 現在の残り点。未入力なら null。 */
  readonly value: number | null;
  /** 有効な値になった時点で即座に呼ばれる。空欄に戻したときは null。 */
  readonly onChange: (value: number | null) => void;
  /**
   * 入力を「終えた」ことが明確になったときだけ呼ばれる（Enter / Done、
   * または値を書き換えたあとの blur）。入力途中の onChange では呼ばない。
   */
  readonly onCommit?: (value: number) => void;
  /** BUST の未知の開始点では、入力確定まで親の状態を保つ。 */
  readonly commitOnly?: boolean;
  /**
   * 範囲外の値を、もう一方のモードへ案内する（250 を CHECKOUT に入れたら SETUP へ）。
   * null を返したときは、これまでどおり範囲のエラーだけを出す。
   */
  readonly redirect?: (value: number) => ScoreRedirect | null;
  /** 着弾の入力中など、主役ではないときの控えめな見た目。 */
  readonly compact?: boolean;
  /** 入力済みの残り点を 1 ずつ増減する ▲ / ▼ を右端に出す。 */
  readonly showStepper?: boolean;
  /** ▲ / ▼ で動ける範囲（SETUP から 170 以下へ降りたときなど、入力の範囲と違うときだけ渡す）。 */
  readonly stepRange?: { readonly min: number; readonly max: number };
  /** 「残り点を変える」から入力欄へ移るための参照。 */
  readonly inputRef?: Ref<HTMLInputElement>;
}

export interface ScoreRedirect {
  /** 例: 「250 は SETUP（171〜350）で見られます。」 */
  readonly message: string;
  /** 例: 「SETUP で見る」 */
  readonly actionLabel: string;
  readonly onSelect: () => void;
}

const toDraft = (value: number | null) => (value === null ? '' : String(value));

/**
 * 残り点の入力。
 *
 * 実戦中はタップ数が少ないほど良いので、確定ボタンは置かない。
 * 有効な整数になった時点で即座に `onChange` を呼び、そのまま候補が再計算される。
 * 入力途中の一時的な無効値（103 を打つ途中の "1"）ではエラーを出さず、
 * blur したときだけ範囲外を指摘する。
 *
 * `onChange`（入力のたび）と `onCommit`（入力を終えたとき）は役割が違う。
 * 103 を打つ途中の "10" もそれ自体は合法な CHECKOUT 値なので、
 * 有効値になっただけで画面を動かすと入力中に視界が飛ぶ。画面移動のような
 * 「入力が終わった前提の処理」は `onCommit` 側でだけ行う。
 */
export function ScoreInput({
  label,
  hint,
  min,
  max,
  placeholder,
  value,
  onChange,
  onCommit,
  commitOnly = false,
  redirect,
  compact = false,
  showStepper = false,
  stepRange = { min, max },
  inputRef,
}: ScoreInputProps) {
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const [draft, setDraft] = useState(() => toDraft(value));
  const [error, setError] = useState<string | null>(null);
  const [redirectInfo, setRedirectInfo] = useState<ScoreRedirect | null>(null);
  const [lastValue, setLastValue] = useState(value);
  /** 最後の commit 以降にユーザーが値を書き換えたか。 */
  const editedRef = useRef(false);

  /*
   * 外から value が変わったとき（「次の3投へ」で残り点が進んだ場合など）は
   * 入力欄も追従させる。追従しないと、古い残り点が表示されたままになる。
   * effect ではなくレンダー中に調整する（React 公式の推奨パターン）。
   */
  if (value !== lastValue) {
    setLastValue(value);
    setDraft(toDraft(value));
    setError(null);
    setRedirectInfo(null);
  }

  const parse = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (trimmed === '' || !/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) return null;
    return parsed;
  };

  /** 入力のたびに呼ばれる。有効な値になった時点で即座に親へ伝える。 */
  const handleInput = (raw: string) => {
    setDraft(raw);
    setError(null); // エラーは入力を終えた（blur した）ときだけ出す。
    setRedirectInfo(null);
    editedRef.current = true;
    /*
     * 空欄も範囲外も、候補を出さない「未入力」として親へ伝える。
     * ここで前の値を残すと、入力欄が 171 なのに途中値 17 の候補が出たままになり、
     * 実戦で別の残り点のルートを読んでしまう。範囲外では計算しない、が仕様。
     */
    const parsed = parse(raw);
    if (!commitOnly) {
      setLastValue(parsed);
      onChange(parsed);
    }
  };

  /** 入力を終えた時点で、まだ範囲外なら理由を示す。空欄はエラーにしない。 */
  const validate = (raw: string) => {
    if (raw.trim() === '' || parse(raw) !== null) {
      setError(null);
      setRedirectInfo(null);
      return;
    }
    const trimmed = raw.trim();
    const other = /^\d+$/.test(trimmed) && redirect ? redirect(Number(trimmed)) : null;
    if (other !== null) {
      setError(null);
      setRedirectInfo(other);
      return;
    }
    setRedirectInfo(null);
    setError(`${min}〜${max} の整数を入力してください。`);
  };

  /**
   * 入力の完了を親へ伝える。
   *
   * `explicit`（Enter / Done）は無条件。blur は、値を書き換えていたときだけにする。
   * 意図しない focus 移動で画面が飛ぶのを避けるため。
   */
  const commit = (raw: string, explicit: boolean) => {
    const parsed = parse(raw);
    const edited = editedRef.current;
    editedRef.current = false;
    if (parsed === null) return;
    if (!explicit && !edited) return;
    onCommit?.(parsed);
  };

  const canStep = (delta: 1 | -1) =>
    value !== null && value + delta >= stepRange.min && value + delta <= stepRange.max;

  /**
   * ▲ / ▼。入力の完了ではないので `onCommit`（答えへの移動）は呼ばない。
   * 打ち込んだ直後に押されたときは、キーボードを閉じるだけにする（この blur も完了として扱わない）。
   */
  const step = (delta: 1 | -1) => {
    if (value === null || !canStep(delta)) return;
    editedRef.current = false;
    document.getElementById(inputId)?.blur();
    onChange(value + delta);
  };

  return (
    <div className={`score-input${compact ? ' score-input--compact' : ''}`}>
      <label className="score-input__labels" htmlFor={inputId}>
        <span className="score-input__label">{label}</span>
        {hint && <span className="score-input__hint">{hint}</span>}
      </label>
      <div className={`score-input__field${showStepper ? ' score-input__field--stepper' : ''}`}>
        <input
          id={inputId}
          ref={inputRef}
          className="score-input__input"
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={3}
          placeholder={placeholder ?? '—'}
          value={draft}
          data-testid="score-input"
          onChange={(event) => handleInput(event.target.value)}
          /* タップしたら現在値を全選択し、次の数字でそのまま置き換えられるようにする。 */
          onFocus={(event) => event.target.select()}
          onBlur={(event) => {
            validate(event.target.value);
            // Tab で ▲ / ▼ へ移っただけなら、まだ残り点を選んでいる途中（答えへ移動しない）。
            if (event.target.parentElement?.contains(event.relatedTarget)) return;
            commit(event.target.value, false);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            const input = event.target as HTMLInputElement;
            validate(input.value);
            /*
             * commit → blur の順に呼ぶ。blur 側では commit 済みとして扱われるので
             * 二重に発火しない。実際の画面移動は keyboard が閉じるのを待ってから
             * 行う（親の onCommit 側の責務）。
             */
            commit(input.value, true);
            input.blur();
          }}
          aria-describedby={error || redirectInfo ? errorId : undefined}
          aria-invalid={error !== null || redirectInfo !== null}
        />
        {showStepper && (
          // 押下で入力欄の blur（＝入力の完了）を起こさない。フォーカスも移さない。
          <div className="score-input__stepper" onMouseDown={(event) => event.preventDefault()}>
            <button
              type="button"
              aria-label="1 増やす"
              data-testid="score-step-up"
              disabled={!canStep(1)}
              onClick={() => step(1)}
            >
              ▲
            </button>
            <button
              type="button"
              aria-label="1 減らす"
              data-testid="score-step-down"
              disabled={!canStep(-1)}
              onClick={() => step(-1)}
            >
              ▼
            </button>
          </div>
        )}
      </div>
      {error && (
        <p className="score-input__error" id={errorId} role="alert">
          {error}
        </p>
      )}
      {redirectInfo && (
        <div className="score-input__redirect" id={errorId} role="alert" data-testid="score-redirect">
          <p className="score-input__redirect-text">{redirectInfo.message}</p>
          <button
            type="button"
            className="score-input__redirect-action"
            data-testid="score-redirect-action"
            // blur → click の順に起きても押せるよう、押下時にフォーカスを奪わない。
            onMouseDown={(event) => event.preventDefault()}
            onClick={redirectInfo.onSelect}
          >
            {redirectInfo.actionLabel}
          </button>
        </div>
      )}
    </div>
  );
}
