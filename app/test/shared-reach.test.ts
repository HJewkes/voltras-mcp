import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { APP_DIR } from '../bundler/shared-code';

const TSC = path.join(APP_DIR, 'node_modules/typescript/bin/tsc');
const ROOT_PACKAGES = path.resolve(APP_DIR, '../node_modules') + path.sep;

// The app's own install is all that CI has. A type that leads to the server's files would need
// packages that only the root installs, and would pass here and fail there.
test('the types the app reads need no package from the root', () => {
  const args = [TSC, '-p', 'tsconfig.typecheck.json', '--noEmit', '--listFilesOnly'];
  const files = execFileSync(process.execPath, args, { cwd: APP_DIR, encoding: 'utf8' });

  expect(files.split('\n').filter((file) => file.startsWith(ROOT_PACKAGES))).toEqual([]);
}, 60_000);
