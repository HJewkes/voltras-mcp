import { type ReactElement, type ReactNode } from 'react';

export interface ScrollAreaProps {
  /** How it takes its height from the box around it. */
  style: { flex?: number; height?: '100%'; minHeight?: number };
  testID?: string;
  /** Cuts off what is too wide, in place of scrolling to it. */
  isClippedSideways?: boolean;
  /** At the bottom of a sheet: as tall as its content, and clear of the home indicator. */
  isInSheet?: boolean;
  children: ReactNode;
}

/** A part of a screen that scrolls up and down on its own. */
export function ScrollArea(props: ScrollAreaProps): ReactElement {
  return (
    <div
      data-testid={props.testID}
      style={{
        ...props.style,
        overflowY: 'auto',
        ...(props.isClippedSideways === true ? { overflowX: 'hidden' } : {}),
        ...(props.isInSheet === true ? { paddingBottom: 'env(safe-area-inset-bottom)' } : {}),
      }}
    >
      {props.children}
    </div>
  );
}
