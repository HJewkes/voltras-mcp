import { ThemeProvider } from '@titan-design/react-ui/theme';
import { StatusBar } from 'react-native';
import { useTitanFonts } from './fonts';
import { PracticeScreen } from './screens/PracticeScreen';

export function App() {
  const areFontsSettled = useTitanFonts();
  if (!areFontsSettled) return null;
  return (
    <ThemeProvider mode="dark">
      <StatusBar barStyle="light-content" />
      <PracticeScreen />
    </ThemeProvider>
  );
}
