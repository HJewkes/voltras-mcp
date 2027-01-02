import { darkThemeCSSVars } from '@titan-design/react-ui/theme';

/**
 * A browser draws a sheet beside the app and not inside it, so it is outside ThemeProvider's
 * element and has none of titan's colours or insets. This gives them to the whole page.
 */
export function shareThemeWithSheets(): void {
  const { style } = document.documentElement;
  for (const [name, value] of Object.entries(darkThemeCSSVars)) style.setProperty(name, value);
}
