/** Every size the rest countdown draws at, for one window (px). */
export interface RestLayout {
  /** Ring beside the buttons, rather than above them. */
  isBeside: boolean;
  ring: number;
  button: number;
  buttonText: number;
  nextText: number;
  captionText: number;
}

/** From here up the page is the wall: two columns, never scrolling. */
const WALL_MIN_WIDTH = 1400;
/** A window with a side shorter than this is a phone, whichever way it is held. */
const PHONE_MAX_SIDE = 600;
/** Beside the session rail, a narrower tablet leaves no room for buttons next to the ring. */
const BESIDE_MIN_WIDTH = 1000;
const LARGE_RING_MIN_WIDTH = 1200;

const PHONE = { button: 72, buttonText: 22, nextText: 16, captionText: 15 };
const TABLET = { button: 112, buttonText: 36, nextText: 24, captionText: 22 };
const WALL = { button: 104, buttonText: 32, nextText: 24, captionText: 18 };

interface WindowSize {
  width: number;
  height: number;
}

/** Below wall width the rest stage is one scrolling column. A window of unknown size is the wall. */
export function isOneColumnRest({ width }: WindowSize): boolean {
  return width > 0 && width < WALL_MIN_WIDTH;
}

export function restLayout(size: WindowSize): RestLayout {
  const { width, height } = size;
  if (!isOneColumnRest(size)) return { ...WALL, isBeside: true, ring: 220 };
  if (width < PHONE_MAX_SIDE) return { ...PHONE, isBeside: false, ring: 232 };
  if (height < PHONE_MAX_SIDE) return { ...PHONE, isBeside: true, ring: 200 };
  if (width < BESIDE_MIN_WIDTH) return { ...TABLET, isBeside: false, ring: 320 };
  return { ...TABLET, isBeside: true, ring: width < LARGE_RING_MIN_WIDTH ? 320 : 360 };
}
