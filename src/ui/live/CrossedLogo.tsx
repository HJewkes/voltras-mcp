import { type ReactElement } from 'react';

/** titan has no crossed Bluetooth logo, so this one is drawn to match its 24-unit stroke set. */
export function CrossedLogo({ color }: { color: string }): ReactElement {
  return (
    <svg
      data-testid="unit-logo-crossed"
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m17 17-5 5V12l-5 5M2 2l20 20M14.5 9.5 17 7l-5-5v4.5" />
    </svg>
  );
}
