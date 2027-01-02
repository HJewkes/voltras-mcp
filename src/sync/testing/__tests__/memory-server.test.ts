import { describeVersionServer } from '../../__tests__/version-server-contract.js';
import { sha256 } from '../../__tests__/sha256.js';
import { createMemoryServer } from '../memory-server.js';

describeVersionServer('the in-memory server', () => createMemoryServer({ sha256 }));
