import { type ReactElement } from 'react';
import { Text } from 'react-native';
import { Button, getSemanticColors } from '@titan-design/react-ui';

const t = getSemanticColors('dark');
const TONES = {
  neutral: { bg: t['surface-raised'], ink: t['text-primary'], edge: t['hairline-strong'] },
  brand: { bg: t['brand-primary-subtle'], ink: t['on-brand-primary-subtle'], edge: 'transparent' },
} as const;

export interface BigButtonProps {
  label: string;
  onPress: () => void;
  height: number;
  fontSize: number;
  tone?: keyof typeof TONES;
  isDisabled?: boolean;
  /** What a screen reader says, when the label alone is not enough. */
  accessibilityLabel?: string;
}

/** titan's Button at a gym touch size, which its `lg` (48px) does not reach. Fills its row. */
export function BigButton(props: BigButtonProps): ReactElement {
  const { label, onPress, height, fontSize, tone = 'neutral', isDisabled = false } = props;
  const { bg, ink, edge } = TONES[tone];
  return (
    <Button
      variant="ghost"
      onPress={onPress}
      isDisabled={isDisabled}
      accessibilityLabel={props.accessibilityLabel ?? label}
      style={{
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        height,
        paddingHorizontal: 4,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 12,
        borderWidth: 1,
        borderColor: edge,
        backgroundColor: bg,
        opacity: isDisabled ? 0.4 : 1,
      }}
    >
      <Text
        numberOfLines={1}
        style={{
          color: ink,
          fontSize,
          fontWeight: '700',
          fontFamily: '"Space Grotesk", sans-serif',
        }}
      >
        {label}
      </Text>
    </Button>
  );
}
