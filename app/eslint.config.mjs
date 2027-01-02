import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// The repo's own confidentiality rule, so the app is held to the same one as src/.
import voltras from '../eslint-rules/no-protocol-detail.mjs';

const NODE_GLOBALS = {
  __dirname: 'readonly',
  console: 'readonly',
  module: 'writable',
  process: 'readonly',
  require: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
};

export default tseslint.config(
  { ignores: ['node_modules/', '.expo/', 'ios/', 'android/', 'dist/', 'photos/'] },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: { voltras },
    rules: { 'voltras/no-protocol-detail': 'error' },
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      // Written by NativeWind, which uses a reference comment.
      '@typescript-eslint/triple-slash-reference': ['error', { types: 'always' }],
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: { globals: NODE_GLOBALS },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // Part of it runs inside the browser.
    files: ['scripts/photograph.mjs', 'scripts/one-row.mjs'],
    languageOptions: {
      globals: {
        document: 'readonly',
        getComputedStyle: 'readonly',
        localStorage: 'readonly',
        window: 'readonly',
      },
    },
  },
);
