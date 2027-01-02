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

/** Every size the effort question draws at (px). */
export interface EffortLayout {
  pad: number;
  gap: number;
  /** Room for either the question or the answer, so swapping them moves nothing. */
  height: number;
  questionText: number;
  tile: number;
  tileText: number;
  answerText: number;
  bodyText: number;
  smallText: number;
  undo: number;
  undoWidth: number;
  undoText: number;
}

const PHONE_EFFORT: EffortLayout = {
  pad: 12,
  gap: 10,
  height: 104,
  questionText: 18,
  tile: 64,
  tileText: 26,
  answerText: 44,
  bodyText: 17,
  smallText: 14,
  undo: 64,
  undoWidth: 116,
  undoText: 22,
};
const TABLET_EFFORT: EffortLayout = {
  pad: 24,
  gap: 16,
  height: 172,
  questionText: 28,
  tile: 120,
  tileText: 44,
  answerText: 72,
  bodyText: 24,
  smallText: 18,
  undo: 104,
  undoWidth: 200,
  undoText: 36,
};
/** Beside the rail on a small tablet the full-size words wrap, which would change the height. */
const NARROW_TABLET_EFFORT: EffortLayout = {
  ...TABLET_EFFORT,
  questionText: 24,
  answerText: 56,
  bodyText: 20,
  smallText: 16,
  undoWidth: 130,
  undoText: 28,
};
const NARROW_TABLET_WIDTH = 1000;
/** The wall's box sits in the narrow right column. */
const WALL_EFFORT: EffortLayout = {
  ...TABLET_EFFORT,
  pad: 16,
  height: 152,
  questionText: 22,
  tile: 104,
  tileText: 36,
  answerText: 56,
  bodyText: 20,
  smallText: 16,
  undoWidth: 130,
  undoText: 28,
};

export function effortLayout(size: WindowSize): EffortLayout {
  if (!isOneColumnRest(size)) return WALL_EFFORT;
  if (Math.min(size.width, size.height) < PHONE_MAX_SIDE) return PHONE_EFFORT;
  return size.width < NARROW_TABLET_WIDTH ? NARROW_TABLET_EFFORT : TABLET_EFFORT;
}
