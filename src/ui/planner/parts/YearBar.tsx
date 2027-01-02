import { type ReactElement } from 'react';
import { Pressable, View } from 'react-native';
import { getSemanticColors } from '@titan-design/react-ui';

import { addDays, daysBetween, shortDate } from '../dates';
import type { BlockSummary } from '../types';
import { Words } from './Words';

const t = getSemanticColors('dark');
const GOALS = {
  hypertrophy: { word: 'Muscle', edge: t['brand-primary'] },
  strength: { word: 'Heavy', edge: t['brand-secondary'] },
} as const;
const NO_GOAL = { word: 'Block', edge: t['text-tertiary'] };
const STATUS_WORD = { done: 'finished', now: 'now', next: 'planned' } as const;
const TODAY_WIDTH = 120;

type Percent = `${number}%`;

/**
 * Every block on one line, as long as it lasted, with the gaps between them and today. titan's
 * MesoProgressBar has no dates, so it can show neither.
 */
export function YearBar({
  blocks,
  today,
  picked = null,
  onPick,
}: {
  /** Oldest first. A phone passes the last few. */
  blocks: readonly BlockSummary[];
  today: string;
  picked?: string | null;
  onPick: (blockId: string) => void;
}): ReactElement | null {
  const first = blocks[0]?.startsOn;
  const last = blocks.at(-1)?.endsOn;
  if (first === undefined || last === undefined) return null;
  const whole = daysBetween(first, last) + 1;
  const share = (from: string, to: string): Percent => `${(daysBetween(from, to) / whole) * 100}%`;
  const hasToday = today >= first && today <= last;
  return (
    <View style={{ height: 78 }} testID="year-bar">
      {blocks.map((block) => (
        <BlockSpan
          key={block.blockId}
          block={block}
          left={share(first, block.startsOn)}
          width={share(block.startsOn, addDays(block.endsOn, 1))}
          isPicked={block.blockId === picked}
          onPress={() => onPick(block.blockId)}
        />
      ))}
      <View style={{ position: 'absolute', left: 0, top: 54 }}>
        <Words size={14} isDim>
          {shortDate(first)}
        </Words>
      </View>
      {hasToday && <TodayMark today={today} left={share(first, today)} />}
    </View>
  );
}

function TodayMark({ today, left }: { today: string; left: Percent }): ReactElement {
  const tick = { position: 'absolute', left, top: 47, width: 2, height: 8 } as const;
  const label = { position: 'absolute', left, top: 54, width: TODAY_WIDTH } as const;
  return (
    <>
      <View style={{ ...tick, backgroundColor: t['text-primary'] }} />
      <View style={{ ...label, marginLeft: -TODAY_WIDTH / 2, alignItems: 'center' }}>
        <Words size={14} isBold>{`Today, ${shortDate(today)}`}</Words>
      </View>
    </>
  );
}

function BlockSpan(props: {
  block: BlockSummary;
  left: Percent;
  width: Percent;
  isPicked: boolean;
  onPress: () => void;
}): ReactElement {
  const { block, left, width, isPicked, onPress } = props;
  const { name, status, startsOn, endsOn } = block;
  const goal = block.goal === null ? NO_GOAL : GOALS[block.goal];
  const dates = `${shortDate(startsOn)} to ${shortDate(endsOn)}`;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${dates}, ${STATUS_WORD[status]}`}
      style={{
        position: 'absolute',
        left,
        width,
        top: 0,
        height: 46,
        paddingTop: 6,
        paddingRight: 3,
      }}
    >
      <View
        style={{
          ...{ flex: 1, borderRadius: 6, justifyContent: 'center', paddingHorizontal: 5 },
          overflow: 'hidden',
          borderWidth: isPicked ? 2 : 1,
          borderColor: isPicked ? t['text-primary'] : goal.edge,
          borderStyle: status === 'next' ? 'dashed' : 'solid',
          backgroundColor: status === 'now' ? t['brand-primary-subtle'] : t['surface-elevated'],
        }}
      >
        <Words size={12} isBold lines={1}>
          {goal.word}
        </Words>
      </View>
    </Pressable>
  );
}
