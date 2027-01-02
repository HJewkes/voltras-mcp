import { WorkoutMemoryStore } from '../../testing/memory-store.js';
import { kindsContract } from './kinds-contract.js';

kindsContract(() => new WorkoutMemoryStore());
