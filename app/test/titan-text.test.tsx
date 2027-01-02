import { render, screen } from '@testing-library/react-native';
import { Typography, type TypographyVariant } from '@titan-design/react-ui';
import { ThemeProvider, darkThemeCSSVars } from '@titan-design/react-ui/theme';
import { StyleSheet, type TextStyle } from 'react-native';
import { TITAN_FONTS } from '../src/fonts';
import { compileStyles, loadStyles } from './titan-styles';

const ROLES: [string, TypographyVariant][] = [
  ['sans', 'button'],
  ['body', 'body1'],
  ['heading', 'h3'],
  ['mono', 'mono'],
];

let css: string;
beforeAll(async () => {
  css = await compileStyles();
});
beforeEach(() => loadStyles(css));

async function drawText(variant: TypographyVariant) {
  await render(
    <ThemeProvider>
      <Typography variant={variant}>Words</Typography>
    </ThemeProvider>,
  );
  const text = screen.getByText('Words');
  return { type: text.type, style: StyleSheet.flatten<TextStyle>(text.props.style) ?? {} };
}

function titanFontFor(role: string): string {
  const value = (darkThemeCSSVars as Record<string, string>)[`--font-family-${role}`];
  return value.split(',')[0].replaceAll("'", '');
}

test('a titan heading draws natively in the theme colour and weight', async () => {
  const { type, style } = await drawText('h3');

  expect(type).toBe('Text');
  expect(style).toMatchObject({
    color: darkThemeCSSVars['--color-text-primary'],
    fontWeight: '700',
  });
});

test.each(ROLES)('the %s font is one plain name that the app loads', async (role, variant) => {
  const { style } = await drawText(variant);

  expect(style.fontFamily).toBe(titanFontFor(role));
  expect(TITAN_FONTS.map(({ fontFamily }) => fontFamily)).toContain(style.fontFamily);
});
