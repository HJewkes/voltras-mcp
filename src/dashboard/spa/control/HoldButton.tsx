import { type CSSProperties, type ReactElement } from 'react';

import { BUTTON_TONES, BigButton } from '../live-page/BigButton';
import { HOLD_MS, useHold } from './use-hold';

/** Stops the browser from scrolling, selecting text or opening a menu under a held finger. */
const HOLDABLE: CSSProperties = {
  touchAction: 'none',
  userSelect: 'none',
  WebkitUserSelect: 'none',
  WebkitTouchCallout: 'none',
};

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
  const hold = useHold(onHeld, onHolding);
  return (
    <div {...(isDisabled ? {} : hold)} style={{ ...HOLDABLE, flex: 1, display: 'flex' }}>
      <BigButton
        label={label}
        accessibilityLabel={`${label}. ${hint}`}
        hint={hint}
        onPress={() => {}}
        height={height}
        fontSize={fontSize}
        isDisabled={isDisabled}
        backdrop={<HoldProgress isHolding={isHolding} />}
      />
    </div>
  );
}

/** Fills the button from the left over the second the hold takes. */
function HoldProgress({ isHolding }: { isHolding: boolean }): ReactElement {
  return (
    <div
      data-testid="hold-progress"
      style={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        width: isHolding ? '100%' : '0%',
        transition: isHolding ? `width ${HOLD_MS}ms linear` : 'none',
        backgroundColor: BUTTON_TONES.brand.bg,
      }}
    />
  );
}
