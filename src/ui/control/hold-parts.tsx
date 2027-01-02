import { type CSSProperties, type ReactElement, type ReactNode } from 'react';

import { HOLD_MS } from './hold-rules';
import { useHold } from './use-hold';

/** Stops the browser from scrolling, selecting text or opening a menu under a held finger. */
const HOLDABLE: CSSProperties = {
  touchAction: 'none',
  userSelect: 'none',
  WebkitUserSelect: 'none',
  WebkitTouchCallout: 'none',
};

export interface HoldAreaProps {
  isDisabled: boolean;
  onHolding: (isHolding: boolean) => void;
  onHeld: () => void;
  children: ReactNode;
}

export function HoldArea({ isDisabled, onHolding, onHeld, children }: HoldAreaProps): ReactElement {
  const hold = useHold(onHeld, onHolding);
  return (
    <div {...(isDisabled ? {} : hold)} style={{ ...HOLDABLE, flex: 1, display: 'flex' }}>
      {children}
    </div>
  );
}

export interface HoldProgressProps {
  isHolding: boolean;
  color: string;
}

/** Fills the button from the left over the second the hold takes. */
export function HoldProgress({ isHolding, color }: HoldProgressProps): ReactElement {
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
        backgroundColor: color,
      }}
    />
  );
}
