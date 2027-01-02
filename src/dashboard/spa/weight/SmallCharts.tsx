/**
 * The two small `#/weight` charts (VW-1010): the change each week and the waist, both
 * SPA-local. `SparkBars` scales bars by size alone and tints them by sign, where this page
 * needs a zero line and one colour; titan's `Sparkline` puts no value on a point, so its
 * scale could not be read.
 */
import React from 'react';

import type { WaistReading, WeeklyChange } from '../../read-models/weight-overview.js';
import type { MassUnit } from '../../../ui/live/mass.js';
import { WEIGHT_CHART_COLORS as C } from './chart-colors.js';
import { buildWaist, buildWeeklyBars, SMALL_CHART_HEIGHT } from './small-chart-model.js';
import type { PlacedText } from './trend-chart-model.js';

const BAR_FONT_PX = 10;

function SmallText(props: { at: PlacedText; fill?: string; size?: number }) {
  return (
    <text
      x={props.at.x}
      y={props.at.y}
      textAnchor={props.at.anchor}
      fill={props.fill ?? C.label}
      fontSize={props.size ?? 12}
      stroke={C.plane}
      strokeWidth={3}
      strokeLinejoin="round"
      paintOrder="stroke"
    >
      {props.at.text}
    </text>
  );
}

function svgFrame(width: number, label: string, testID: string) {
  return {
    role: 'img',
    'aria-label': label,
    width,
    height: SMALL_CHART_HEIGHT,
    viewBox: `0 0 ${String(width)} ${String(SMALL_CHART_HEIGHT)}`,
    style: { display: 'block', overflow: 'visible' } as React.CSSProperties,
    'data-testid': testID,
  };
}

/** Bars before the phase began sit back; the weeks inside it match the headline. */
function barOpacity(b: { latest: boolean; beforePhase: boolean }): number {
  if (b.latest) return 1;
  return b.beforePhase ? 0.2 : 0.8;
}

export function WeeklyChangeChart(props: {
  weeks: readonly WeeklyChange[];
  unit: MassUnit;
  width: number;
  phaseStartOn: string | null;
}): React.JSX.Element {
  const model = buildWeeklyBars(props.weeks, props.unit, props.width, props.phaseStartOn);
  return (
    <svg {...svgFrame(props.width, 'Change in the trend each week', 'weight-weekly-chart')}>
      <line x1={0} x2={props.width} y1={model.zeroY} y2={model.zeroY} stroke={C.dot} />
      {model.phaseStart !== null && (
        <g data-testid="weight-weekly-phase-start">
          <line
            x1={model.phaseStart.x}
            x2={model.phaseStart.x}
            y1={16}
            y2={SMALL_CHART_HEIGHT}
            stroke={C.label}
            strokeDasharray="3 4"
          />
          <SmallText at={model.phaseStart.label} />
        </g>
      )}
      {model.bars.map((b, i) =>
        b.bar === null ? null : (
          <g key={i} data-testid="weight-weekly-bar">
            <rect
              x={b.x}
              y={b.bar.y}
              width={b.width}
              height={b.bar.height}
              rx={3}
              fill={C.series}
              opacity={barOpacity(b)}
              data-before-phase={b.beforePhase ? 'true' : undefined}
            />
            {b.bar.label !== null && <SmallText at={b.bar.label} size={BAR_FONT_PX} />}
          </g>
        ),
      )}
    </svg>
  );
}

export function WaistChart(props: {
  readings: readonly WaistReading[];
  mean: readonly WaistReading[][];
  width: number;
  today: string;
}): React.JSX.Element {
  const model = buildWaist(props.readings, props.mean, props.width, props.today);
  return (
    <svg {...svgFrame(props.width, 'Waist readings', 'weight-waist-chart')}>
      {model.meanPaths.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="none"
          stroke={C.series}
          strokeWidth={2.5}
          data-testid="weight-waist-mean"
        />
      ))}
      {model.dots.map((d, i) => (
        <circle key={i} cx={d.x} cy={d.y} r={4} fill={C.series} data-testid="weight-waist-dot" />
      ))}
      {model.valueLabels.map((l, i) => (
        <SmallText key={`v${String(i)}`} at={l} fill={C.strong} />
      ))}
      {model.xLabels.map((l, i) => (
        <SmallText key={`x${String(i)}`} at={l} />
      ))}
    </svg>
  );
}
