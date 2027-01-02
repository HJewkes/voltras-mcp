import { Children, useState, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { Words } from '../../../src/ui/planner/parts/Words';

/** Cards side by side when each has `min` points of room, one under the other when not. */
export function Grid({ min, children }: { min: number; children: ReactNode }): ReactElement {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 14 }}>
      {Children.map(children, (child) => (
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: min, minWidth: 0, gap: 14 }}>
          {child}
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
