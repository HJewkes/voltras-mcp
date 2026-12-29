import { type ReactElement, type ReactNode } from 'react';
import { Text } from 'react-native';
import { Button, getSemanticColors } from '@titan-design/react-ui';

const t = getSemanticColors('dark');
export const BUTTON_TONES = {
  neutral: { bg: t['surface-raised'], ink: t['text-primary'], edge: t['hairline-strong'] },
  brand: { bg: t['brand-primary-subtle'], ink: t['on-brand-primary-subtle'], edge: 'transparent' },
} as const;

export interface BigButtonProps {
  label: string;
  onPress: () => void;
  height: number;
  fontSize: number;
  tone?: keyof typeof BUTTON_TONES;
  isDisabled?: boolean;
  /** What a screen reader says, when the label alone is not enough. */
  accessibilityLabel?: string;
  /** A second, smaller line under the label. */
  hint?: string;
  /** Drawn behind the label, clipped to the button. */
  backdrop?: ReactNode;
}

/** titan's Button at a gym touch size, which its `lg` (48px) does not reach. Fills its row. */
export function BigButton(props: BigButtonProps): ReactElement {
  const { label, onPress, height, fontSize, tone = 'neutral', isDisabled = false } = props;
  const { bg, ink, edge } = BUTTON_TONES[tone];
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
        flexDirection: props.hint === undefined ? 'row' : 'column',
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 12,
        borderWidth: 1,
        borderColor: edge,
        backgroundColor: bg,
        opacity: isDisabled ? 0.4 : 1,
      }}
    >
      {props.backdrop}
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
      {props.hint !== undefined && (
        <Text
          numberOfLines={1}
          style={{ color: ink, fontSize: 15, fontFamily: '"Nunito Sans", sans-serif' }}
        >
          {props.hint}
        </Text>
      )}
    </Button>
  );
}
