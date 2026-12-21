/**
 * CALLER の進行役（アプリで 1 つ）と、更新の確認に使う保存状態。
 * 進行は画面を移っても残るので、CallerPage だけでなくアプリ全体（App.tsx）からも参照する。
 */
import { CallerController, resultSaveState, type ControllerState } from '../engine/caller/controller';
import { IndexedDbCallerStore } from '../storage/callerIndexedDbStore';

/** 画面を移っても進行中の試合を保てるよう、アプリの中で 1 つだけ持つ（保存先は端末内の IndexedDB）。 */
export const callerController = new CallerController(new IndexedDbCallerStore());

/**
 * 更新（再読み込み）の確認に使う状態。active: 進行中、または終えた結果を履歴へ保存できていない。
 * unsaved: 保存せずに続けている・保存の失敗中・保存の途中・終了の保存前（再読み込みで最後に保存できた時点まで戻る）。
 * 画面を移っても進行は残るので、アプリ全体（App.tsx）でもこの関数で判断する。
 */
export function callerSessionFlags(state: ControllerState): { readonly active: boolean; readonly unsaved: boolean } {
  const session = state.session;
  const over = session !== null && (session.status === 'complete' || session.status === 'aborted');
  const active = session !== null && !over;
  const ending = over && resultSaveState(state) !== 'saved';
  return {
    active: active || ending,
    unsaved: ending || (active && (state.unsaved || state.failure !== null || state.busy || state.saving)),
  };
}
