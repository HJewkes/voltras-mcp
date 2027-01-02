import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { JetBrainsMono_400Regular } from '@expo-google-fonts/jetbrains-mono/400Regular';
import { JetBrainsMono_500Medium } from '@expo-google-fonts/jetbrains-mono/500Medium';
import { JetBrainsMono_600SemiBold } from '@expo-google-fonts/jetbrains-mono/600SemiBold';
import { JetBrainsMono_700Bold } from '@expo-google-fonts/jetbrains-mono/700Bold';
import { NunitoSans_400Regular } from '@expo-google-fonts/nunito-sans/400Regular';
import { NunitoSans_500Medium } from '@expo-google-fonts/nunito-sans/500Medium';
import { NunitoSans_600SemiBold } from '@expo-google-fonts/nunito-sans/600SemiBold';
import { NunitoSans_700Bold } from '@expo-google-fonts/nunito-sans/700Bold';
import { SpaceGrotesk_400Regular } from '@expo-google-fonts/space-grotesk/400Regular';
import { SpaceGrotesk_500Medium } from '@expo-google-fonts/space-grotesk/500Medium';
import { SpaceGrotesk_600SemiBold } from '@expo-google-fonts/space-grotesk/600SemiBold';
import { SpaceGrotesk_700Bold } from '@expo-google-fonts/space-grotesk/700Bold';
import { useFonts, type FontFamilyDefinition, type FontSource } from 'expo-font';

const WEIGHTS = [400, 500, 600, 700];

function family(fontFamily: string, files: FontSource[]): FontFamilyDefinition {
  return {
    fontFamily,
    fontDefinitions: files.map((path, index) => ({
      path,
      weight: WEIGHTS[index],
      style: 'normal',
    })),
  };
}

/** The four families titan's theme names, each under the exact name titan asks for. */
export const TITAN_FONTS = [
  family('Inter', [Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold]),
  family('JetBrains Mono', [
    JetBrainsMono_400Regular,
    JetBrainsMono_500Medium,
    JetBrainsMono_600SemiBold,
    JetBrainsMono_700Bold,
  ]),
  family('Nunito Sans', [
    NunitoSans_400Regular,
    NunitoSans_500Medium,
    NunitoSans_600SemiBold,
    NunitoSans_700Bold,
  ]),
  family('Space Grotesk', [
    SpaceGrotesk_400Regular,
    SpaceGrotesk_500Medium,
    SpaceGrotesk_600SemiBold,
    SpaceGrotesk_700Bold,
  ]),
];

/** True once the fonts have loaded or failed; a failed font falls back to the system's. */
export function useTitanFonts(): boolean {
  const [isLoaded, error] = useFonts(TITAN_FONTS);
  return isLoaded || error !== null;
}
