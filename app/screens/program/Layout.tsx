import type { ReactNode } from 'react';
import { View } from 'react-native';

/** Two things at the ends of a line, one under the other when they do not fit. */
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

/** Buttons that fit beside each other on the narrowest phone. They never run over. */
export function OneRow({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>{children}</View>;
}

export function Wrap({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      {children}
    </View>
  );
}
