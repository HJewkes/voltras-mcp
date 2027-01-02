import { WorkoutMemoryStore } from '../../testing/memory-store.js';
import { engineContract } from './engine-contract.js';

engineContract({ makeStore: () => new WorkoutMemoryStore(), canUpdate: true });
