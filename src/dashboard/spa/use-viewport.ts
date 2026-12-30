/**
 * Viewport breakpoint hook for the operator routes (VW-121).
 *
 * ── Why a JS media query and not a CSS one ────────────────────────────────
 * The rule this SPA inherits from the live page is that LAYOUT goes through
 * `style`, never `className` — titan components are react-native-web Views,
 * which silently drop Tailwind layout utilities. That rules out `sm:flex-col`
 * and every other class-based breakpoint, so the breakpoint has to be a value
 * the component branches on. `matchMedia` is that value.
 *
 * `useSyncExternalStore` rather than `useState` + a resize listener: the width
 * is external mutable state, and the concurrent-safe subscription is three
 * lines here versus an effect that renders one frame at the wrong layout.
 *
 * The wall runs at desktop width and never resizes, so this costs it one
 * `matchMedia` call and no listeners that ever fire.
 */
import { useSyncExternalStore } from 'react';
import { primitiveBreakpoints } from '@titan-design/react-ui';

/**
 * Below this width the two-column planner stacks. 768px is the tablet-portrait
 * boundary: at 390px (iPhone) the right column collapsed to ~110px and wrapped
 * caption text one character per line, and anything under ~768 is squeezed
 * enough that two columns of cards is worse than one.
 */
export const NARROW_BREAKPOINT_PX = 768;

const NARROW_QUERY = `(max-width: ${NARROW_BREAKPOINT_PX - 1}px)`;
/** Where titan's nav rail becomes a bottom bar, so the live page turns to its phone layout with it. */
const PHONE_QUERY = `(max-width: ${primitiveBreakpoints.sm - 1}px)`;

/** From here the session summary fits three cards side by side. An iPad held sideways is 1180 px. */
export const WIDE_BREAKPOINT_PX = 1100;

const WIDE_QUERY = `(min-width: ${WIDE_BREAKPOINT_PX}px)`;

function subscribeTo(query: string, onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const list = window.matchMedia(query);
  list.addEventListener('change', onChange);
  return () => list.removeEventListener('change', onChange);
}

function matches(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(query).matches;
}

const subscribeNarrow = (onChange: () => void): (() => void) => subscribeTo(NARROW_QUERY, onChange);
const matchesNarrow = (): boolean => matches(NARROW_QUERY);
const subscribePhone = (onChange: () => void): (() => void) => subscribeTo(PHONE_QUERY, onChange);
const matchesPhone = (): boolean => matches(PHONE_QUERY);
const subscribeWide = (onChange: () => void): (() => void) => subscribeTo(WIDE_QUERY, onChange);
const matchesWide = (): boolean => matches(WIDE_QUERY);

/** True when the viewport is narrower than {@link NARROW_BREAKPOINT_PX}. */
export function useIsNarrowViewport(): boolean {
  return useSyncExternalStore(subscribeNarrow, matchesNarrow, () => false);
}

/** True on a phone held upright: narrower than titan's `sm`, where the nav is a bottom bar. */
export function useIsPhoneViewport(): boolean {
  return useSyncExternalStore(subscribePhone, matchesPhone, () => false);
}

/** True from {@link WIDE_BREAKPOINT_PX} up. */
export function useIsWideViewport(): boolean {
  return useSyncExternalStore(subscribeWide, matchesWide, () => false);
}
