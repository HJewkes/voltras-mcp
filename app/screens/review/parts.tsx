// What only the review pages need. Layout goes through `style`, because react-native-web drops
// layout class names.

import { getSemanticColors } from '@titan-design/react-ui';
import { Children, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { Act } from '../../../src/ui/planner/parts/Act';
import type { SendState } from '../../../src/ui/planner/use-planner';

const t = getSemanticColors('dark');

/** A name and its value on one line, or on two when they do not fit. */
export function Between({ children }: { children: ReactNode }) {
  return (
    <View
      style={{
        ...{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
        ...{ justifyContent: 'space-between', columnGap: 12, rowGap: 4 },
      }}
    >
      {children}
    </View>
  );
}

interface TilesProps {
  columns: number;
  gap?: number;
  rowGap?: number;
  children: ReactNode;
}
/** Equal columns, filled row by row. */
export function Tiles({ columns, gap = 14, rowGap = gap, children }: TilesProps) {
  const all = Children.toArray(children);
  const rows = Array.from({ length: Math.ceil(all.length / columns) }, (_, row) =>
    Array.from({ length: columns }, (_, column) => all[row * columns + column] ?? null),
  );
  return (
    <View style={{ gap: rowGap }}>
      {rows.map((row, i) => (
        <View key={i} style={{ flexDirection: 'row', gap }}>
          {row.map((tile, column) => (
            <View key={column} style={{ flex: 1, minWidth: 0 }}>
              {tile}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** An answer that was not saved says so until it is, or until another one is given. */
export function NotSaved({ state, onRetry }: { state: SendState; onRetry: () => void }) {
  if (state.kind !== 'refused' && state.kind !== 'unknown') return null;
  return (
    <View role="alert" style={{ gap: 8 }}>
      <Text
        className="font-body"
        style={{ color: t['status-warning'], fontSize: 16, lineHeight: 21 }}
      >
        {state.kind === 'refused' ? state.why.text : 'This may not have been saved.'}
      </Text>
      {state.kind === 'unknown' && <Act onPress={onRetry}>Try again</Act>}
    </View>
  );
}
