import { type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { useStore } from 'zustand';
import { getSemanticColors } from '@titan-design/react-ui';

import type { TodaysWorkout } from '../../../dashboard/read-models/todays-workout.js';
import { TODAY_LINES, WORKOUT_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { ScrollArea } from '../../ScrollArea';
import { HEADING, Line } from '../card-parts';
import { StartOrConnect } from '../Connect';
import { canConnectUnplanned } from '../connect-view';
import { TodaysList } from '../TodaysList';
import { unfinishedWorkout } from '../unfinished-view';
import { workoutStore } from '../workout-taps';
import { dashboardStore } from '../../../dashboard/spa/store';
import { useIsWideViewport } from '../../../dashboard/spa/use-viewport';
import { ChangedBlock, LastTimeBlock, MusclesBlock } from './blocks';
import { TrendCarousel, WeekBlock } from './history-blocks';
import { oldPlanWords, plannedCounts } from './start-model';

const HAIRLINE = getSemanticColors('dark')['hairline-default'];

/**
 * The main area before a workout (VW-1273): a look at today's session, over a Start button that
 * stays in view. The lifts themselves are in the session rail, or in a list on a phone.
 */
export function StartScreen({
  today,
  isPhone,
}: {
  today: TodaysWorkout;
  isPhone: boolean;
}): ReactElement {
  const pad = isPhone ? 16 : 20;
  return (
    <View testID="start-screen" style={{ flex: 1, minHeight: 0 }}>
      <ScrollArea style={{ flex: 1, minHeight: 0 }}>
        <View style={{ padding: pad, gap: 14 }}>
          <Heading {...{ today, isPhone }} />
          {isPhone && <TodaysList exercises={today.exercises} />}
          <Look {...{ today, isPhone }} />
        </View>
      </ScrollArea>
      <StartBar workoutId={today.id} isPhone={isPhone} />
    </View>
  );
}

function Heading({ today, isPhone }: { today: TodaysWorkout; isPhone: boolean }): ReactElement {
  const oldPlan = oldPlanWords(today);
  const small = isPhone ? 17 : 19;
  return (
    <View style={{ gap: 3 }}>
      {/* The rail beside it, or the strip above it on a phone, has the workout's name. */}
      <Line size={isPhone ? 25 : 32} weight="700" font={HEADING}>
        {LINES.today.text}
      </Line>
      <Line size={small} isDim>
        {fillSlots(LINES.counts.text, plannedCounts(today.exercises))}
      </Line>
      {oldPlan !== null && <Line size={small}>{oldPlan}</Line>}
    </View>
  );
}

/** The blocks: in two columns where the main area is wide enough, else one under the other. */
function Look({ today, isPhone }: { today: TodaysWorkout; isPhone: boolean }): ReactElement {
  const displayUnit = useStore(dashboardStore, (s) => s.displayUnit);
  const isWide = useIsWideViewport();
  const { muscles, lastTime } = today.look;
  const compared = (
    <>
      {/* First, so an iPad held sideways shows it with no scrolling. */}
      <TrendCarousel exercises={today.exercises} displayUnit={displayUnit} />
      {/* A phone's list says it on each lift. */}
      {!isPhone && <ChangedBlock exercises={today.exercises} displayUnit={displayUnit} />}
      <LastTimeBlock
        title={TODAY_LINES.lastTime.text}
        none={TODAY_LINES.noLastTime.text}
        last={lastTime}
        displayUnit={displayUnit}
      />
    </>
  );
  const trained = (
    <>
      <MusclesBlock muscles={muscles} />
      <WeekBlock muscles={muscles} />
    </>
  );
  return (
    <View style={{ flexDirection: isWide ? 'row' : 'column', gap: 14 }}>
      <Column isWide={isWide}>{compared}</Column>
      <Column isWide={isWide}>{trained}</Column>
    </View>
  );
}

function Column({ isWide, children }: { isWide: boolean; children: ReactNode }): ReactElement {
  return <View style={{ gap: 14, ...(isWide ? { flex: 1, minWidth: 0 } : {}) }}>{children}</View>;
}

/**
 * The same bar on a day with nothing planned (VW-1305): Connect until both units are here, and never
 * Start. A start that is offered or asked about, and a workout a restart cut off, each have their
 * own card on the page, and that card has Connect (VW-1282).
 */
export function ConnectBar({ isPhone }: { isPhone: boolean }): ReactElement | null {
  const canConnect = useStore(dashboardStore, (s) => canConnectUnplanned(s.snapshot));
  const isAsked = useStore(workoutStore, (s) => s.question?.kind === 'start');
  const isCutOff = useStore(dashboardStore, (s) => unfinishedWorkout(s.snapshot) !== null);
  return canConnect && !isAsked && !isCutOff ? (
    <StartBar workoutId={null} isPhone={isPhone} />
  ) : null;
}

/** Pinned under the scroll, so Start and Connect need no scrolling however much is above it. */
function StartBar({
  workoutId,
  isPhone,
}: {
  workoutId: string | null;
  isPhone: boolean;
}): ReactElement {
  return (
    <View
      testID="start-bar"
      style={{
        paddingHorizontal: isPhone ? 16 : 20,
        paddingVertical: 12,
        gap: 8,
        borderTopWidth: 1,
        borderColor: HAIRLINE,
      }}
    >
      <StartOrConnect {...{ workoutId, isPhone }} />
    </View>
  );
}
