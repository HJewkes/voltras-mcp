import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { SHARED_DIR } from '../bundler/shared-code';

// `webElements` lets titan's SVG through, so ours is looked for here.
test('a shared screen that draws its own SVG has a native version', () => {
  const screens = globSync('ui/**/*.tsx', { cwd: SHARED_DIR }).map((file) =>
    path.join(SHARED_DIR, file),
  );
  const drawn = screens.filter((file) => readFileSync(file, 'utf8').includes('<svg'));

  expect(drawn.length).toBeGreaterThan(0);
  expect(drawn.filter((file) => !existsSync(file.replace('.tsx', '.native.tsx')))).toEqual([]);
});
