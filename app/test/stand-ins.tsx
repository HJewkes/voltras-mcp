// titan's icons are web drawings until its next release, so a native test draws an empty box for
// each. Only tests do this: a real phone still needs that release.
jest.mock('../node_modules/@titan-design/react-ui/src/components/icons/SvgIcon', () => ({
  ICON_VIEWBOX: 24,
  SvgIcon: () => null,
}));

// The real one waits for the phone to say where its notch is, and a test has no phone.
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default,
);
