import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  PREFERENCES_KEY,
  isPreferencesUnsaved,
  loadPreferences,
  savePreferences,
  type Preferences,
  type Theme,
} from '../storage/preferences';

/** ユーザー設定（MY ROUTE など）の状態を作る。アプリでは App が 1 つだけ作り、PreferencesContext で配る。 */
export function usePreferencesState() {
  // 初期化時に 1 度だけ読む。localStorage が使えない環境では既定値が返る。
  const [preferences, setPreferences] = useState<Preferences>(() => loadPreferences());

  // 別のタブで変えた設定に追いつく（key が null は、保存先がまるごと消されたとき）。
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === PREFERENCES_KEY || event.key === null) setPreferences(loadPreferences());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const update = useCallback((next: Preferences) => {
    savePreferences(next);
    setPreferences(next);
  }, []);

  const setPreferredDoubles = useCallback(
    (ids: readonly string[]) => {
      update({ ...loadPreferences(), preferredDoubles: [...ids] });
    },
    [update],
  );

  const setTheme = useCallback(
    (theme: Theme) => {
      update({ ...loadPreferences(), theme });
    },
    [update],
  );

  return { preferences, unsaved: isPreferencesUnsaved(), update, setPreferredDoubles, setTheme };
}

export const PreferencesContext = createContext<ReturnType<typeof usePreferencesState> | null>(null);

/** 共有しているユーザー設定。画面を移っても、保存できない端末でも、同じ状態を見る。 */
export function usePreferences() {
  const shared = useContext(PreferencesContext);
  if (shared === null) throw new Error('usePreferences は PreferencesContext の中で使います');
  return shared;
}
