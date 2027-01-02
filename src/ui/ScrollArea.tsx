import { type ReactElement, type ReactNode } from 'react';

export interface ScrollAreaProps {
  /** How it takes its height from the box around it. */
  style: { flex?: number; height?: '100%'; minHeight?: number };
  testID?: string;
  children: ReactNode;
}

/** A part of a screen that scrolls up and down on its own. */
export function ScrollArea({ style, testID, children }: ScrollAreaProps): ReactElement {
  return (
    <div data-testid={testID} style={{ ...style, overflowY: 'auto' }}>
      {children}
    </div>
  );
}
