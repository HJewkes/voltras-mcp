import { MemoryStore } from '../../testing/memory-store.js';
import { engineContract } from './engine-contract.js';

engineContract({ makeStore: () => new MemoryStore(), canUpdate: true });
