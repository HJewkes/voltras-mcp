import { Children, useState, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { Words } from '../../../src/ui/planner/parts/Words';

const GAP = 14;

/** Cards side by side in even columns of at least `min` points, or one under the other. */
export function Grid({ min, children }: { min: number; children: ReactNode }): ReactElement {
  const [room, setRoom] = useState(0);
  const cards = Children.toArray(children);
  const fitting = Math.max(1, Math.floor((room + GAP) / (min + GAP)));
  const columns = Math.min(fitting, cards.length);
  const width = columns <= 1 ? '100%' : Math.floor((room - GAP * (columns - 1)) / columns);
  return (
    <View
      onLayout={({ nativeEvent }) => setRoom(nativeEvent.layout.width)}
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: GAP }}
    >
      {cards.map((card, i) => (
        <View key={i} style={{ width, minWidth: 0 }}>
          {card}
        </View>
      ))}
    </View>
  );
}

/** titan's line chart takes its width in points. */
export function Measured({
  height,
  children,
}: {
  height: number;
  children: (width: number) => ReactNode;
}): ReactElement {
  const [width, setWidth] = useState(0);
  return (
    <View
      testID="measured"
      onLayout={({ nativeEvent }) => setWidth(Math.floor(nativeEvent.layout.width))}
      style={{ alignSelf: 'stretch', minHeight: height }}
    >
      {width > 0 && children(width)}
    </View>
  );
}

/** What a number is, and the number. */
export function Fact({ name, children }: { name: string; children: string }): ReactElement {
  return (
    <Between>
      <Words>{name}</Words>
      <Words isBold>{children}</Words>
    </Between>
  );
}

export function Between({ children }: { children: ReactNode }): ReactElement {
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
