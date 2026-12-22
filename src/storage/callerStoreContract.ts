/**
 * CallerStore の契約テストを vitest で流す（事例は callerStoreContractCases.ts。実ブラウザの IndexedDB でも同じ事例を流す）。
 * テスト専用（アプリからは import しない）。
 */
import { describe, it } from 'vitest';
import type { CallerStore } from '../engine/caller/contract';
import { CALLER_STORE_CONTRACT_CASES } from './callerStoreContractCases';

export function describeCallerStoreContract(name: string, makeStore: () => CallerStore | Promise<CallerStore>): void {
  describe(`CallerStore の契約（${name}）`, () => {
    for (const c of CALLER_STORE_CONTRACT_CASES) it(c.name, async () => c.run(await makeStore()));
  });
}
