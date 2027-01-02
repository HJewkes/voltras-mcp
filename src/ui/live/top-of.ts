import { type ComponentRef } from 'react';
import { type View } from 'react-native';

/** Tells how far down the window a view starts. At once on the web, where a view is an element. */
export function withTopOf(
  view: ComponentRef<typeof View> | null,
  tell: (top: number) => void,
): void {
  const element = view as unknown as Element | null;
  tell(element?.getBoundingClientRect().top ?? 0);
}
