import { spawnSync } from 'node:child_process';
import path from 'node:path';

const APP_DIR = path.resolve(__dirname, '..');

test('the app lint refuses a device value', () => {
  const planted = `export const value = ${['0x', '1f'].join('')};\n`;

  const { stdout, status } = spawnSync(
    path.join(APP_DIR, 'node_modules/.bin/eslint'),
    ['--stdin', '--stdin-filename', 'bundler/planted.js'],
    { cwd: APP_DIR, input: planted, encoding: 'utf8' },
  );

  expect(status).toBe(1);
  expect(stdout).toContain('voltras/no-protocol-detail');
});
