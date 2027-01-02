import { Children, type ReactNode } from 'react';
import { View } from 'react-native';

/** A line with something at each end. It wraps when both do not fit. */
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

export function Wrap(props: { children: ReactNode; gap?: number; align?: 'center' | 'flex-end' }) {
  const { children, gap = 8, align = 'center' } = props;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: align, gap }}>
      {children}
    </View>
  );
}

/** Wide buttons: equal shares of one row on a phone, one under the other elsewhere. */
export function Buttons({ isOneRow, children }: { isOneRow: boolean; children: ReactNode }) {
  if (!isOneRow) return <View style={{ gap: 8 }}>{children}</View>;
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {Children.toArray(children).map((button, i) => (
        <View key={i} style={{ flex: 1, minWidth: 0 }}>
          {button}
        </View>
      ))}
    </View>
  );
}

/** Two columns on an iPad held sideways, one under the other everywhere else. */
export function TwoColumns({
  isWide,
  left,
  right,
}: {
  isWide: boolean;
  left: ReactNode;
  right: ReactNode;
}) {
  const column = { gap: 14, ...(isWide ? { flex: 1, minWidth: 0 } : {}) };
  return (
    <View style={{ flexDirection: isWide ? 'row' : 'column', gap: 14 }}>
      <View style={column}>{left}</View>
      <View style={column}>{right}</View>
    </View>
  );
}
