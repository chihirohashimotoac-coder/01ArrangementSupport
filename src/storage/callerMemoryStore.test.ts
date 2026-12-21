import { MemoryCallerStore } from './callerMemoryStore';
import { describeCallerStoreContract } from './callerStoreContract';

describeCallerStoreContract('メモリ実装', () => new MemoryCallerStore());
