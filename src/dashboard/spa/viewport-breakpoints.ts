import { primitiveBreakpoints } from '@titan-design/react-ui';

/**
 * Below this width the two-column planner stacks. 768px is the tablet-portrait
 * boundary: at 390px (iPhone) the right column collapsed to ~110px and wrapped
 * caption text one character per line, and anything under ~768 is squeezed
 * enough that two columns of cards is worse than one.
 */
export const NARROW_BREAKPOINT_PX = 768;

/** Where titan's nav rail becomes a bottom bar, so the live page turns to its phone layout with it. */
export const PHONE_BREAKPOINT_PX = primitiveBreakpoints.sm;

/** From here the session summary fits three cards side by side. An iPad held sideways is 1180 px. */
export const WIDE_BREAKPOINT_PX = 1100;
