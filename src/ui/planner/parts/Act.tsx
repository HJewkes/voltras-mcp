import { type ReactElement } from 'react';
import { Text } from 'react-native';
import { Button, getSemanticColors } from '@titan-design/react-ui';

import { BUTTON_TONES } from '../../live/BigButton';

const t = getSemanticColors('dark');
/** The live screen's button colours, and one with no box for the least of three choices. */
const TONES = {
  main: BUTTON_TONES.brand,
  plain: BUTTON_TONES.neutral,
  quiet: { bg: 'transparent', ink: t['text-secondary'], edge: 'transparent' },
} as const;

interface ActProps {
  children: string;
  onPress: () => void;
  tone?: keyof typeof TONES;
  isDisabled?: boolean;
  /** What a screen reader says, when the words alone are not enough. */
  label?: string;
  isWide?: boolean;
  /** Less room at the sides, where several share a phone's row. */
  isTight?: boolean;
}

/** titan's Button, at a size that can be hit with gloves on. */
export function Act(props: ActProps): ReactElement {
  const { children, onPress, tone = 'plain', isDisabled = false, label } = props;
  const { isWide = false, isTight = false } = props;
  const { bg, ink, edge } = TONES[tone];
  return (
    <Button
      variant="ghost"
      onPress={onPress}
      isDisabled={isDisabled}
      accessibilityLabel={label ?? children}
      style={{
        ...{ height: 'auto', minHeight: tone === 'main' || isWide ? 52 : 44 },
        ...{ paddingHorizontal: isTight ? 10 : 16, paddingVertical: 8 },
        ...{ alignItems: 'center', justifyContent: 'center' },
        ...{ borderRadius: 12, borderWidth: 1, borderColor: edge, backgroundColor: bg },
        opacity: isDisabled ? 0.4 : 1,
        ...(isWide ? { alignSelf: 'stretch' } : {}),
      }}
    >
      <ButtonWords color={ink} size={17}>
        {children}
      </ButtonWords>
    </Button>
  );
}

export function StepButton(props: {
  sign: '+' | '−';
  label: string;
  onPress: () => void;
  isDisabled?: boolean;
}): ReactElement {
  const { sign, label, onPress, isDisabled = false } = props;
  const { bg, ink, edge } = TONES.plain;
  return (
    <Button
      variant="ghost"
      onPress={onPress}
      isDisabled={isDisabled}
      accessibilityLabel={label}
      style={{
        ...{ width: 52, height: 52, paddingHorizontal: 0 },
        ...{ alignItems: 'center', justifyContent: 'center' },
        ...{ borderRadius: 12, borderWidth: 1, borderColor: edge, backgroundColor: bg },
        opacity: isDisabled ? 0.4 : 1,
      }}
    >
      <ButtonWords color={ink} size={26}>
        {sign}
      </ButtonWords>
    </Button>
  );
}

function ButtonWords(props: { color: string; size: number; children: string }): ReactElement {
  const { color, size, children } = props;
  return (
    <Text
      className="font-heading"
      style={{ color, fontSize: size, fontWeight: '700', textAlign: 'center' }}
    >
      {children}
    </Text>
  );
}
