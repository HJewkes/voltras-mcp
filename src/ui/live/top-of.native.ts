import { type ComponentRef } from 'react';
import { type View } from 'react-native';

/** Tells how far down the window a view starts, a moment later. */
export function withTopOf(
  view: ComponentRef<typeof View> | null,
  tell: (top: number) => void,
): void {
  if (view === null) return tell(0);
  view.measureInWindow((_left, top) => tell(top));
}
