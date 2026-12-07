/**
 * The three small `#/weight` charts (VW-1010): the change each week, the waist and the body
 * fat. The waist is titan's `Sparkline`. The weekly bars and the body-fat dots are SPA-local:
 * `SparkBars` scales bars by size alone and tints them by sign, where this page needs a zero
 * line and one colour, and nothing in titan draws a dot with its own error bar.
 */
import React from 'react';
import { Sparkline } from '@titan-design/react-ui/workout';

import type {
  BodyFatPoint,
  WaistReading,
  WeeklyChange,
} from '../../read-models/weight-overview.js';
import type { MassUnit } from '../live-page/mass.js';
import { dayMs } from './chart-geometry.js';
import { WEIGHT_CHART_COLORS as C } from './chart-colors.js';
import { buildBodyFat, buildWeeklyBars, SMALL_CHART_HEIGHT } from './small-chart-model.js';
import type { PlacedText } from './trend-chart-model.js';
import { dayText } from './weight-model.js';

const BAR_FONT_PX = 10;

function SmallText(props: { at: PlacedText; fill?: string; size?: number }) {
  return (
    <text
      x={props.at.x}
      y={props.at.y}
      textAnchor={props.at.anchor}
      fill={props.fill ?? C.label}
      fontSize={props.size ?? 12}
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

export function WeeklyChangeChart(props: {
  weeks: readonly WeeklyChange[];
  unit: MassUnit;
  width: number;
}): React.JSX.Element {
  const model = buildWeeklyBars(props.weeks, props.unit, props.width);
  return (
    <svg {...svgFrame(props.width, 'Change in the trend each week', 'weight-weekly-chart')}>
      <line x1={0} x2={props.width} y1={model.zeroY} y2={model.zeroY} stroke={C.dot} />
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
              opacity={b.latest ? 1 : 0.6}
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
  width: number;
  today: string;
}): React.JSX.Element {
  const { readings } = props;
  const first = readings[0];
  const last = readings[readings.length - 1];
  return (
    <div data-testid="weight-waist-chart">
      <Sparkline
        data={readings.map((r) => r.inches)}
        xValues={readings.map((r) => dayMs(r.on))}
        width={props.width}
        height={SMALL_CHART_HEIGHT - 20}
        color={C.series}
        showDots
        highlightLast
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
        <span style={{ color: C.label, fontSize: 12 }}>{dayText(first.on, props.today)}</span>
        {readings.length > 1 && (
          <span style={{ color: C.label, fontSize: 12 }}>{dayText(last.on, props.today)}</span>
        )}
      </div>
    </div>
  );
}

export function BodyFatChart(props: {
  runs: readonly BodyFatPoint[][];
  width: number;
  today: string;
}): React.JSX.Element {
  const model = buildBodyFat(props.runs, props.width, props.today);
  return (
    <svg
      {...svgFrame(
        props.width,
        'Body fat readings with measurement error',
        'weight-body-fat-chart',
      )}
    >
      {model.runPaths.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="none"
          stroke={C.series}
          strokeWidth={1.5}
          opacity={0.6}
          data-testid="weight-body-fat-run"
        />
      ))}
      {model.dots.map((dot, i) => (
        <g key={i} data-testid="weight-body-fat-dot">
          {dot.error !== null && (
            <line
              x1={dot.x}
              x2={dot.x}
              y1={dot.error.top}
              y2={dot.error.bottom}
              stroke={C.series}
              strokeWidth={8}
              strokeLinecap="round"
              opacity={0.25}
              data-testid="weight-body-fat-error"
            />
          )}
          <circle cx={dot.x} cy={dot.y} r={4.5} fill={C.series} />
          {dot.label !== null && <SmallText at={dot.label} fill={C.strong} />}
        </g>
      ))}
      {model.xLabels.map((l, i) => (
        <SmallText key={i} at={l} />
      ))}
    </svg>
  );
}
