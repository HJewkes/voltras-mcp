import { type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { useStore } from 'zustand';
import { Surface, getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';

import { RELEASE_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { BUTTON_TONES, BigButton } from '../live-page/BigButton';
import { limbSide } from '../limb';
import { dashboardStore } from '../store';
import { currentResult, releaseStore, sendRelease, type ReleaseResult } from './release-load';
import { HOLD_MS, needsHold, useHold } from './use-hold';

const HAIRLINE = getSemanticColors('dark')['hairline-default'];

interface Size {
  button: number;
  buttonWidth: number;
  buttonText: number;
  resultText: number;
  padX: number;
  padY: number;
  gap: number;
  /** Where the result goes: on a line of its own, under the stop line, or beside it. */
  result: 'below' | 'under' | 'beside';
}

/** A window with a side shorter than this gets the phone sizes. */
const COMPACT_MAX_SIDE = 600;
/** From here up the result fits beside the stop line, so the band can be low. */
const WIDE_MIN_WIDTH = 1000;
const COMPACT: Size = {
  button: 64,
  buttonWidth: 168,
  buttonText: 20,
  resultText: 18,
  padX: 12,
  padY: 10,
  gap: 12,
  result: 'below',
};
const TALL: Size = {
  button: 84,
  buttonWidth: 264,
  buttonText: 28,
  resultText: 22,
  padX: 24,
  padY: 10,
  gap: 24,
  result: 'under',
};
/** Low on purpose: a tablet on its side has no height to spare under the band. */
const WIDE: Size = { ...TALL, button: 60, resultText: 20, padY: 5, result: 'beside' };

function sizeFor({ width, height }: { width: number; height: number }): Size {
  if (Math.min(width, height) < COMPACT_MAX_SIDE) return COMPACT;
  return width < WIDE_MIN_WIDTH ? TALL : WIDE;
}

/** Stops the browser from scrolling, selecting text or opening a menu under a held finger. */
const HOLDABLE: CSSProperties = {
  touchAction: 'none',
  userSelect: 'none',
  WebkitUserSelect: 'none',
  WebkitTouchCallout: 'none',
};

/**
 * "Release load" beside the line that says how to stop (VW-848). It is not how a set is stopped:
 * a tap crosses the network and Bluetooth, and either can fail.
 */
export function ReleaseLoad({ stopLine }: { stopLine: ReactNode }): ReactElement {
  const size = sizeFor(useWindowDimensions());
  const isBeside = size.result === 'beside';
  const words = <ResultLines size={size} />;
  return (
    <Surface level="background">
      <View
        testID="release-load"
        style={{
          paddingHorizontal: size.padX,
          paddingVertical: size.padY,
          gap: 8,
          borderBottomWidth: 1,
          borderBottomColor: HAIRLINE,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
          <View
            style={{
              flex: 1,
              minWidth: 0,
              ...(isBeside ? { flexDirection: 'row', alignItems: 'center', gap: size.gap } : {}),
            }}
          >
            {stopLine}
            {size.result !== 'below' && words}
          </View>
          <View style={{ width: size.buttonWidth, flexDirection: 'row' }}>
            {needsHold() ? <HoldButton size={size} /> : <TapButton size={size} />}
          </View>
        </View>
        {size.result === 'below' && words}
      </View>
    </Surface>
  );
}

function TapButton({ size }: { size: Size }): ReactElement {
  const isSending = useStore(releaseStore, (s) => s.isSending);
  return (
    <BigButton
      label={LINES.button.text}
      onPress={() => void sendRelease()}
      height={size.button}
      fontSize={size.buttonText}
      isDisabled={isSending}
    />
  );
}

/** A click alone does nothing here, whether it comes from a touch, a key or a screen reader. */
function HoldButton({ size }: { size: Size }): ReactElement {
  const isSending = useStore(releaseStore, (s) => s.isSending);
  const hold = useHold(() => void sendRelease());
  return (
    <div {...(isSending ? {} : hold)} style={{ ...HOLDABLE, flex: 1, display: 'flex' }}>
      <BigButton
        label={LINES.button.text}
        accessibilityLabel={`${LINES.button.text}. ${LINES.holdHint.text}`}
        hint={LINES.holdHint.text}
        onPress={() => {}}
        height={size.button}
        fontSize={size.buttonText}
        isDisabled={isSending}
        backdrop={<HoldProgress />}
      />
    </div>
  );
}

/** Fills the button from the left over the second the hold takes. */
function HoldProgress(): ReactElement {
  const isHolding = useStore(releaseStore, (s) => s.isHolding);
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
        backgroundColor: BUTTON_TONES.brand.bg,
      }}
    />
  );
}

function ResultLines({ size }: { size: Size }): ReactElement | null {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const state = useStore(releaseStore);
  const result = currentResult(state, snapshot);
  const lines = state.isSending ? [LINES.sending.text] : result === null ? [] : wordsFor(result);
  const color = useOnSurfaceColor('primary');
  if (lines.length === 0) return null;
  return (
    <View testID="release-result" role={result?.kind === 'not-confirmed' ? 'alert' : 'status'}>
      {lines.map((line) => (
        <Text
          key={line}
          style={{
            color,
            fontSize: size.resultText,
            lineHeight: Math.round(size.resultText * 1.25),
            fontFamily: '"Nunito Sans", sans-serif',
            fontWeight: '700',
          }}
        >
          {line}
        </Text>
      ))}
    </View>
  );
}

function wordsFor(result: ReleaseResult): string[] {
  if (result.kind === 'released') return [LINES.released.text];
  const names = result.slots.map(sideName);
  if (names.length === 0) return [LINES.notConfirmed.text];
  const last =
    names.length === 1
      ? fillSlots(LINES.sideNotConfirmed.text, { side: names[0] })
      : fillSlots(LINES.sidesNotConfirmed.text, { sides: joinSides(names) });
  return [LINES.notConfirmed.text, last];
}

/** "Left", "Right", or the unit's own slot name where it is bound to no side. */
function sideName(slot: string): string {
  const name = limbSide({ slotId: slot, device: {} }) ?? slot;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function joinSides([first, ...rest]: string[]): string {
  return [first, ...rest.map((name) => name.toLowerCase())].join(' and ');
}
