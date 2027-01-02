import { getSemanticColors } from '@titan-design/react-ui';
import { getHeatmapColor, MUSCLE_TO_SVG_SLUGS } from '@titan-design/react-ui/bodymap';
import type { ReactElement } from 'react';
import { View } from 'react-native';
import Highlighter, { type Slug } from 'react-native-body-highlighter';
import type { TitanMuscleGroup } from '../../../exercises/muscle-map';
import { MUSCLE_WORDS } from '../muscle-words';

// Published as CommonJS: some bundlers leave the component under `default`.
const Body = (Highlighter as { default?: typeof Highlighter }).default ?? Highlighter;

const t = getSemanticColors('dark');
/** One colour for "trained". How much is in the list beside it. */
const LIT = getHeatmapColor('ontrack', 'dark');
const ON_THE_BACK: ReadonlySet<TitanMuscleGroup> = new Set<TitanMuscleGroup>([
  ...(['triceps', 'lats', 'upper_back', 'rear_delts'] as const),
  ...(['hamstrings', 'glutes', 'calves'] as const),
]);

/**
 * Front and back side by side. titan's BodyMap always shows a front or back switch and a list of
 * "enough" or "too few", so this draws the same figure without them.
 */
export function Bodies({ muscles }: { muscles: readonly TitanMuscleGroup[] }): ReactElement {
  const label =
    muscles.length === 0
      ? 'No muscles trained'
      : `Trained: ${muscles.map((muscle) => MUSCLE_WORDS[muscle].toLowerCase()).join(', ')}`;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, paddingVertical: 12 }}
    >
      {(['front', 'back'] as const).map((side) => (
        <Body
          key={side}
          side={side}
          scale={0.75}
          gender="male"
          defaultFill={t['surface-elevated']}
          border={t['hairline-default']}
          data={slugsOn(side, muscles).map((slug) => ({ slug, color: LIT }))}
        />
      ))}
    </View>
  );
}

function slugsOn(side: 'front' | 'back', muscles: readonly TitanMuscleGroup[]): Slug[] {
  const shown = muscles.filter((muscle) => ON_THE_BACK.has(muscle) === (side === 'back'));
  return [...new Set(shown.flatMap((muscle) => MUSCLE_TO_SVG_SLUGS[muscle]))] as Slug[];
}
