import path from 'node:path';
import { render, screen } from '@testing-library/react-native';
import { BigButton } from '../../src/dashboard/spa/live-page/BigButton';
import { resolveRequest } from '../bundler/metro-resolver';
import { APP_DIR, SHARED_DIR } from '../bundler/shared-code';

const SHARED_FILE = path.join(SHARED_DIR, 'ui/screen.tsx');
const ROOT_REACT = path.resolve(APP_DIR, '../node_modules/react/index.js');

function contextFinding(filePath: string) {
  const find = jest.fn().mockReturnValue({ type: 'sourceFile', filePath });
  const context = {
    originModulePath: SHARED_FILE,
    unstable_conditionNames: ['import'],
    resolveRequest: find,
  };
  return { context, find };
}

test('a shared screen draws natively on the React the app uses', async () => {
  await render(<BigButton label="Next set" height={64} fontSize={20} onPress={() => undefined} />);

  expect(screen.getByText('Next set').type).toBe('Text');
});

test('a package that shared code imports is looked up from the app', () => {
  const { context, find } = contextFinding(path.join(APP_DIR, 'node_modules/react/index.js'));

  resolveRequest(context, 'react', 'ios');

  expect(find.mock.calls[0][0]).toMatchObject({ originModulePath: path.join(APP_DIR, 'index.ts') });
});

test('a package found only at the root is refused by name', () => {
  const { context } = contextFinding(ROOT_REACT);

  expect(() => resolveRequest(context, 'react', 'ios')).toThrow('"react" is not installed in app/');
});

test('a shared `./file.js` import finds the TypeScript file', () => {
  const { context, find } = contextFinding(path.join(SHARED_DIR, 'ui/words.ts'));

  resolveRequest(context, './words.js', 'ios');

  expect(find.mock.calls[0][1]).toBe('./words');
});
