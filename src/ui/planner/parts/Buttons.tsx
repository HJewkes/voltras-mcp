import { Children, type ReactNode } from 'react';
import { View } from 'react-native';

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
