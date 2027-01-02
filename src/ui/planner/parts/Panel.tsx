import { type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { getSemanticColors, Surface } from '@titan-design/react-ui';

import { Words } from './Words';

const t = getSemanticColors('dark');
const EDGES = {
  brand: t['brand-primary'],
  warning: t['status-warning'],
  success: t['status-success'],
} as const;

/** A card. `tone` puts a coloured edge on it, for a notice. */
export function Panel({
  title,
  side,
  tone,
  gap = 10,
  testID,
  children,
}: {
  title?: string;
  /** Across from the title. */
  side?: ReactNode;
  tone?: keyof typeof EDGES;
  gap?: number;
  testID?: string;
  children?: ReactNode;
}): ReactElement {
  const edge = tone === undefined ? {} : { borderLeftWidth: 5, borderLeftColor: EDGES[tone] };
  return (
    <Surface raise={1} testID={testID} style={{ padding: 16, gap, borderRadius: 12, ...edge }}>
      {title !== undefined && (
        <View
          style={{
            ...{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
            ...{ justifyContent: 'space-between', columnGap: 12, rowGap: 4 },
          }}
        >
          <Words isTitle size={17}>
            {title}
          </Words>
          {side}
        </View>
      )}
      {children}
    </Surface>
  );
}
