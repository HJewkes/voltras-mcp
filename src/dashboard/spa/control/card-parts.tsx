import { type ReactElement, type ReactNode } from 'react';
import { Text, View, type TextStyle } from 'react-native';
import { getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';

const BODY = '"Nunito Sans", sans-serif';
export const HEADING = '"Space Grotesk", sans-serif';

export function Row({ children }: { children: ReactNode }): ReactElement {
  return <View style={{ flexDirection: 'row', gap: 10 }}>{children}</View>;
}

export function Line({
  size,
  isDim = false,
  weight = '400',
  font = BODY,
  children,
}: {
  size: number;
  isDim?: boolean;
  weight?: TextStyle['fontWeight'];
  font?: string;
  children: string;
}): ReactElement {
  const color = useOnSurfaceColor(isDim ? 'secondary' : 'primary');
  return (
    <Text
      style={{
        color,
        fontSize: size,
        lineHeight: Math.round(size * 1.28),
        fontFamily: font,
        fontWeight: weight,
      }}
    >
      {children}
    </Text>
  );
}

const t = getSemanticColors('dark');
const MARKS = {
  quiet: t['hairline-strong'],
  good: t['status-success'],
  warning: t['status-warning'],
} as const;

/** A message with a coloured bar at its left. */
export function Marked({
  tone,
  testID,
  children,
}: {
  tone: keyof typeof MARKS;
  testID: string;
  children: ReactNode;
}): ReactElement {
  return (
    <View testID={testID} role="alert" style={{ flexDirection: 'row', gap: 12 }}>
      <View style={{ width: 6, borderRadius: 3, backgroundColor: MARKS[tone] }} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>{children}</View>
    </View>
  );
}
