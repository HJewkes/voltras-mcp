import { type ReactElement } from 'react';

import { BUTTON_TONES, BigButton } from '../../dashboard/spa/live-page/BigButton';
import { HoldArea, HoldProgress } from './hold-parts';

/** A click alone does nothing here, whether it comes from a touch, a key or a screen reader. */
export function HoldButton({
  label,
  hint,
  height,
  fontSize,
  isDisabled = false,
  isHolding,
  onHolding,
  onHeld,
}: {
  label: string;
  hint: string;
  height: number;
  fontSize: number;
  isDisabled?: boolean;
  isHolding: boolean;
  onHolding: (isHolding: boolean) => void;
  onHeld: () => void;
}): ReactElement {
  return (
    <HoldArea {...{ isDisabled, onHolding, onHeld }}>
      <BigButton
        label={label}
        accessibilityLabel={`${label}. ${hint}`}
        hint={hint}
        onPress={() => {}}
        height={height}
        fontSize={fontSize}
        isDisabled={isDisabled}
        backdrop={<HoldProgress isHolding={isHolding} color={BUTTON_TONES.brand.bg} />}
      />
    </HoldArea>
  );
}
