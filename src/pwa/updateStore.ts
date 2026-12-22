/**
 * 「新しいバージョンが待機している」状態の保持。
 *
 * Service Worker の API へは触らない。ここが知っているのは
 *
 *   - 更新が待機しているか（表示するかどうか）
 *   - 更新を適用する関数（登録側から渡される）
 *
 * の 2 つだけで、`virtual:pwa-register` を import しない。
 * そうしておくと、画面側のテストが Service Worker の有無に依存しない。
 */
export type UpdateState =
  /** 更新は待機していない。 */
  | 'idle'
  /** 更新が待機していて、ユーザーへ知らせている。 */
  | 'available'
  /** 更新は待機しているが、ユーザーが閉じた。 */
  | 'dismissed';

type Applier = () => void | Promise<void>;

let state: UpdateState = 'idle';
let applier: Applier | null = null;
/**
 * 読み込み直したときに失うもの。0: 進行中なし。1: 進行中（一時保存してあり再開できる）。2: 保存できていない部分がある。
 * 「更新」を選んだ時点に確認したものより大きくなっていたら、読み込み直す前に確認し直す。
 */
export type UpdateRisk = 0 | 1 | 2;
/** このタブで「更新」を選んだときに確認した、失うもの（選んでいなければ null）。 */
let acknowledged: UpdateRisk | null = null;
/** 新しい版がこのタブを制御し始めた（読み込み直す手段）。まだなら null。 */
let activated: (() => void) | null = null;
let reloading = false;
/** いまの失うもの（画面側が登録する。読み込み直す直前に呼ぶ）。 */
let currentRisk: () => UpdateRisk = () => 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** 状態の変化を受け取る。戻り値を呼ぶと解除される（useSyncExternalStore 用）。 */
export function subscribeUpdateState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getUpdateState(): UpdateState {
  return state;
}

/**
 * 新しいバージョンが待機したことを記録する。
 *
 * 一度閉じられたあとでも、さらに新しいビルドが待機すれば再び知らせる
 * （前に閉じたのは、その時点の更新に対する返事だから）。
 */
export function markUpdateAvailable(): void {
  if (state === 'available') return;
  state = 'available';
  emit();
}

/** ユーザーがお知らせを閉じた。更新そのものは待機したまま。 */
export function dismissUpdate(): void {
  if (state !== 'available') return;
  state = 'dismissed';
  emit();
}

/** 更新を適用する手段を登録する（Service Worker の登録側から呼ぶ）。 */
export function setUpdateApplier(next: Applier | null): void {
  applier = next;
}

/** いまの失うものを返す関数を登録する（App が登録する）。 */
export function setUpdateRisk(next: () => UpdateRisk): void {
  currentRisk = next;
}

/**
 * このタブで「更新」が選ばれた。risk はそのとき確認した（画面に示した）失うもの。
 *
 * 読み込み直すのは、新しい版が制御を始めたとき（updateActivated）で、ここでは待たない。
 * 既に新しい版の制御下に入っていれば（別のタブで適用された）、すぐ読み込み直す判断へ進む。
 * 手段が無い場合（登録に失敗した場合など）は何もしない。
 */
export function applyPendingUpdate(risk: UpdateRisk = currentRisk()): void {
  acknowledged = risk;
  if (activated !== null) reloadIfAcknowledged();
  else void applier?.();
}

/**
 * 新しい版がこのタブを制御し始めた（Service Worker の登録側から呼ぶ）。
 * このタブで「更新」を選び、その後に失うものが増えていないときだけ読み込み直す。
 * 別のタブで適用された更新、または選んだ後に保存できていない進行などが生じたときは、勝手に読み込み直さず、
 * お知らせを出し直して改めて「更新」の確認を経る。
 */
export function updateActivated(reload: () => void): void {
  activated = reload;
  reloadIfAcknowledged();
}

function reloadIfAcknowledged(): void {
  if (reloading || activated === null) return;
  if (acknowledged !== null && currentRisk() <= acknowledged) {
    reloading = true; // 読み込み直しは一度だけ（制御開始の通知が重なっても繰り返さない）
    activated();
    return;
  }
  acknowledged = null;
  state = 'available';
  emit();
}

/** テスト用。モジュール状態を初期化する。 */
export function resetUpdateStore(): void {
  state = 'idle';
  applier = null;
  acknowledged = null;
  activated = null;
  reloading = false;
  currentRisk = () => 0;
  listeners.clear();
}
