import { useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { ChevronRightIcon, getSemanticColors, primitiveBreakpoints } from '@titan-design/react-ui';
import { SetsRepsLoad } from '@titan-design/react-ui/workout';

import { badgeFor, loadCells, loadText, repsText } from '../load-words';
import { liftedFor, shortReason } from '../reason-words';
import type { PlanLift } from '../types';
import { Tag } from './Tag';
import { Words } from './Words';

const t = getSemanticColors('dark');

/** What is unsure about a lift's load, or how it changed. Nothing when there is nothing to say. */
export function LiftBadge({ row }: { row: Pick<PlanLift, 'load' | 'since'> }): ReactElement | null {
  const badge = badgeFor(row);
  if (badge === null) return null;
  return <Tag tone={badge.tone}>{badge.text}</Tag>;
}

const LOAD_SIZE = 16;
/** titan draws the line in JetBrains Mono, where every letter is this share of its size wide. */
const LETTER_WIDTH = 0.6;

/** `3 × 8–10 @ 190 lb total`, with `(95 each)` on an iPad when one line holds it. */
function LoadLine({ row }: { row: PlanLift }): ReactElement {
  const { sets, load } = row;
  const isPhone = useWindowDimensions().width < primitiveBreakpoints.sm;
  const [width, setWidth] = useState(0);
  const reps = repsText(row);
  const full = loadCells(load);
  const letters = `${sets} × ${reps} @ ${full.load} ${full.unit}`.length;
  const hasRoom = !isPhone && letters * LOAD_SIZE * LETTER_WIDTH <= width;
  return (
    <View onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
      <SetsRepsLoad
        {...{ sets, reps, fontSize: LOAD_SIZE }}
        {...loadCells(load, { hasRoom })}
        accessibilityLabel={`${sets} sets of ${reps} reps, ${loadText(load)}`}
        style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap' }}
      />
    </View>
  );
}

/** A planned lift: its name, a badge, `3 × 8–10 @ 140 lb` and the reason in a few words. */
export function LiftRow({
  row,
  isFirst = false,
  onPress,
  children,
}: {
  row: PlanLift;
  /** No line above the first row. */
  isFirst?: boolean;
  onPress?: () => void;
  /** Under the reason, such as today's sets. */
  children?: ReactNode;
}): ReactElement {
  const { lift, load, reason } = row;
  const style = {
    gap: 4,
    paddingVertical: 11,
    borderTopWidth: isFirst ? 0 : 1,
    borderColor: t['hairline-default'],
  };
  const body = (
    <>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flexShrink: 1 }}>
          <Words isTitle size={17}>
            {lift.name}
          </Words>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <LiftBadge row={row} />
          {onPress !== undefined && <ChevronRightIcon size={18} color={t['text-tertiary']} />}
        </View>
      </View>
      <LoadLine row={row} />
      {reason !== null && (
        <Words isDim size={15}>
          {shortReason(reason, liftedFor(load))}
        </Words>
      )}
      {children}
    </>
  );
  if (onPress === undefined) return <View style={style}>{body}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={lift.name}
      style={style}
    >
      {body}
    </Pressable>
  );
}
