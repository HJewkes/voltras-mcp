import { useState, type ReactNode } from 'react';
import { Pressable, Text, View, type LayoutChangeEvent } from 'react-native';
import {
  ChevronRightIcon,
  GhostSpark,
  RomProgressionChart,
  STATE_LABEL,
  Surface,
  VelocityHero,
  getSemanticColors,
  useOnSurfaceColor,
} from '@titan-design/react-ui';
import { BODY_FONT, HEADING_FONT } from '../fonts';

import type { BarView } from '../../dashboard/spa/bar-lane';
import { BarUnitsChip } from './BarUnits';
import type { LiveFatigueModel } from './fatigue-model';
import { setFatigueState, type FatigueState, type FatigueStop } from './fatigue-state';
import { CURVE_CHART_LABEL, RANGE_CHART_LABEL, fatigueLineDetail } from './live-copy';
import { velocityLossPct, type CompletedSet, type LiveDashboardModel } from './model';
import { PhoneSheet } from './PhoneSheet';

const t = getSemanticColors('dark');
const TONE: Record<FatigueState, string> = {
  productive: t['status-success'],
  threshold: t['status-warning'],
  stop: t['status-error'],
};
const PAD = 16;

interface FatigueRead {
  word: string;
  detail: string;
  color: string;
}

/** One set's line: the wall card's own word and colour rule, with the reasons spelled out. */
function readFatigue(input: {
  fatigue: LiveFatigueModel;
  lossPct: number | null;
  stop: FatigueStop;
  /** How many leading reps have finished; a rep in progress would read as a short one. */
  settledReps: number;
}): FatigueRead {
  const { fatigue, lossPct, stop, settledReps } = input;
  const { verdict } = fatigue;
  return {
    word: verdict === null ? 'Warming up' : STATE_LABEL[verdict.state],
    detail: fatigueLineDetail({
      verdict,
      lossPct,
      romM: fatigue.romProgression.slice(0, settledReps).map((rep) => rep.romM),
      shortThresholdM: fatigue.romShortThresholdM,
    }),
    color:
      verdict === null ? t['text-tertiary'] : TONE[setFatigueState({ lossPct, stop, verdict })],
  };
}

function FatigueLine({ read, size }: { read: FatigueRead; size: 'stage' | 'row' }) {
  const wordColor = useOnSurfaceColor('primary');
  const detailColor = useOnSurfaceColor('secondary');
  const isStage = size === 'stage';
  return (
    <View
      testID="fatigue-line"
      style={{ flexDirection: 'row', gap: 12, minHeight: isStage ? 58 : 44 }}
    >
      <View style={{ width: 6, borderRadius: 3, backgroundColor: read.color }} />
      <View style={{ flex: 1, justifyContent: 'center' }}>
        <Text
          style={{
            color: wordColor,
            fontSize: isStage ? 28 : 20,
            lineHeight: isStage ? 36 : 26,
            fontFamily: HEADING_FONT,
            fontWeight: '700',
          }}
        >
          {read.word}
        </Text>
        {read.detail !== '' && (
          <Text
            style={{
              color: detailColor,
              fontSize: isStage ? 16 : 14,
              lineHeight: isStage ? 21 : 18,
              fontFamily: BODY_FONT,
            }}
          >
            {read.detail}
          </Text>
        )}
      </View>
    </View>
  );
}

/**
 * The open set on a phone (VW-1118, fatigue option A): the speed bars fill the stage and one
 * line under them says how the set is going. The range and curve charts wait for the rest.
 */
export function PhoneFatigueStage({
  model,
  fatigue,
  bar,
}: {
  model: LiveDashboardModel;
  fatigue: LiveFatigueModel;
  bar: BarView | null;
}) {
  const [height, setHeight] = useState(0);
  const { live, session } = model;
  return (
    <View testID="phone-fatigue-stage" style={{ flex: 1, padding: PAD, gap: PAD }}>
      {bar !== null && <BarUnitsChip chip={bar.chip} />}
      <View
        style={{ flex: 1, flexBasis: 0, minHeight: 0, overflow: 'hidden' }}
        onLayout={(e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height)}
      >
        {height > 0 && (
          <VelocityHero
            velocities={live.repVelocities}
            targetReps={session.targetReps ?? undefined}
            liveRepIndex={live.repVelocities.length - 1}
            lossThresholds={live.fatigueStop.bands}
            height={height}
          />
        )}
      </View>
      <OpenSetLine model={model} fatigue={fatigue} settledReps={live.repVelocities.length} />
    </View>
  );
}

/** The line for the set in progress, under one lane or two. */
export function OpenSetLine({
  model,
  fatigue,
  settledReps,
}: {
  model: LiveDashboardModel;
  fatigue: LiveFatigueModel;
  settledReps: number;
}) {
  const { velocityLossPct: lossPct, fatigueStop: stop } = model.live;
  return <FatigueLine read={readFatigue({ fatigue, lossPct, stop, settledReps })} size="stage" />;
}

/** The same line for the set just finished, on the rest screen; a tap opens that set's charts. */
export function PhoneLastSet({
  set,
  fatigue,
  doneLine,
  targetReps,
}: {
  set: CompletedSet;
  fatigue: LiveFatigueModel;
  doneLine: string;
  targetReps?: number;
}) {
  const [isOpen, setOpen] = useState(false);
  const read = readFatigue({
    fatigue,
    lossPct: velocityLossPct(set.reps),
    stop: set.fatigueStop,
    settledReps: set.reps.length,
  });
  return (
    <Surface raise={1}>
      <Pressable
        testID="last-set"
        role="button"
        onPress={() => setOpen(true)}
        style={{ padding: 12, gap: 6 }}
      >
        <ChartLabel>{doneLine}</ChartLabel>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <FatigueLine read={read} size="row" />
          </View>
          <ChevronRightIcon size={18} color={t['text-secondary']} />
        </View>
      </Pressable>
      <PhoneSheet title="Last set" isOpen={isOpen} onClose={() => setOpen(false)}>
        <LastSetCharts set={set} fatigue={fatigue} read={read} targetReps={targetReps} />
      </PhoneSheet>
    </Surface>
  );
}

function LastSetCharts({
  set,
  fatigue,
  read,
  targetReps,
}: {
  set: CompletedSet;
  fatigue: LiveFatigueModel;
  read: FatigueRead;
  targetReps?: number;
}) {
  const [width, setWidth] = useState(0);
  const hasCurves = fatigue.velocityCurves.some((curve) => curve.samples.length > 0);
  return (
    <View style={{ padding: PAD, gap: 20 }}>
      <FatigueLine read={read} size="stage" />
      <View onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
        <VelocityHero
          velocities={set.reps}
          targetReps={targetReps}
          lossThresholds={set.fatigueStop.bands}
          height={130}
        />
      </View>
      {fatigue.romProgression.length > 0 && (
        <LabelledChart label={RANGE_CHART_LABEL}>
          <RomProgressionChart
            points={fatigue.romProgression}
            workingStandardM={fatigue.romWorkingStandardM}
            shortThresholdM={fatigue.romShortThresholdM}
            plannedReps={fatigue.plannedReps}
            barHeight={64}
          />
        </LabelledChart>
      )}
      {hasCurves && width > 0 && (
        <LabelledChart label={CURVE_CHART_LABEL}>
          <GhostSpark
            curves={fatigue.velocityCurves}
            width={width}
            height={110}
            targetTempoSeconds={fatigue.targetTempoSeconds}
          />
        </LabelledChart>
      )}
    </View>
  );
}

function LabelledChart({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: 4 }}>
      <ChartLabel>{label}</ChartLabel>
      {children}
    </View>
  );
}

function ChartLabel({ children }: { children: string }) {
  const color = useOnSurfaceColor('secondary');
  return (
    <Text style={{ color, fontSize: 14, lineHeight: 18, fontFamily: BODY_FONT }}>{children}</Text>
  );
}
