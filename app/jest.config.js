const preset = require('jest-expo/ios/jest-preset');

// Packages that ship TypeScript or modern modules, so they are compiled like the app's own code.
const COMPILED_PACKAGES = [
  '@noble',
  '@titan-design',
  '@voltras',
  'd3-',
  'internmap',
  'nativewind',
  'react-native-css-interop',
];

module.exports = {
  ...preset,
  testMatch: ['<rootDir>/test/**/*.test.{ts,tsx}'],
  setupFilesAfterEnv: [...(preset.setupFilesAfterEnv ?? []), '<rootDir>/test/stand-ins.tsx'],
  resolver: '<rootDir>/bundler/jest-resolver.js',
  transform: { ...preset.transform, '\\.mjs$': preset.transform['\\.[jt]sx?$'] },
  transformIgnorePatterns: preset.transformIgnorePatterns.map((pattern) =>
    pattern.replace('(.pnpm|', `(.pnpm|${COMPILED_PACKAGES.join('|')}|`),
  ),
};
