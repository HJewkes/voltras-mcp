import { type ReactElement, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { ChevronRightIcon, getSemanticColors } from '@titan-design/react-ui';
import { SetsRepsLoad } from '@titan-design/react-ui/workout';

import { badgeFor, loadCells, loadText, repsText } from '../load-words';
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

/** A planned lift: its name, a badge, `3 × 8–10 @ 140 lb` and the reason. */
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
  const { lift, sets, load, reason } = row;
  const reps = repsText(row);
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
      <SetsRepsLoad
        {...{ sets, reps, fontSize: 16 }}
        {...loadCells(load)}
        accessibilityLabel={`${sets} sets of ${reps} reps, ${loadText(load)}`}
        style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap' }}
      />
      {reason !== null && (
        <Words isDim size={15}>
          {reason.text}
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
