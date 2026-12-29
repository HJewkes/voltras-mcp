import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { getSemanticColors } from '@titan-design/react-ui';

const t = getSemanticColors('dark');
export const HAIRLINE = t['hairline-default'];
export const HEADING_FONT = '"Space Grotesk", sans-serif';
const BODY_FONT = '"Nunito Sans", sans-serif';

/** Inline styles, because react-native-web's own Text font and colour beat a class. */
export function DevicesText(props: {
  children: ReactNode;
  size?: number;
  dim?: boolean;
  heading?: boolean;
}): React.JSX.Element {
  const size = props.size ?? 16;
  return (
    <Text
      style={{
        color: props.dim === true ? t['text-secondary'] : t['text-primary'],
        fontSize: size,
        lineHeight: Math.round(size * 1.4),
        fontWeight: props.heading === true ? '700' : '500',
        fontFamily: props.heading === true ? HEADING_FONT : BODY_FONT,
      }}
    >
      {props.children}
    </Text>
  );
}

export function Step(props: { n: number; title: string; children?: ReactNode }): React.JSX.Element {
  return (
    <View style={{ flexDirection: 'row', gap: 16 }}>
      <View style={{ width: 18 }}>
        <DevicesText size={22} heading dim>
          {props.n}
        </DevicesText>
      </View>
      <View style={{ flex: 1, gap: 6 }}>
        <DevicesText size={20}>{props.title}</DevicesText>
        {props.children}
      </View>
    </View>
  );
}
