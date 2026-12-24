/**
 * The main `#/weight` chart (VW-1010, VW-1090): readings as dots, the 7-day trend as lines
 * broken at gaps inside a faint band of a typical day's spread, today, the dashed projection
 * inside its band, weekly weigh-ins joined by a finely dashed line, the first two weeks of a
 * new phase hatched, the 2 weeks settling after a break in weigh-ins, the milestone lines, the
 * planned rate when an accepted goal has one, a clinic scale's readings as their own grey line,
 * and month-only dates as hollow points. Draws `buildTrendChart`'s model and nothing else.
 *
 * SPA-local because titan's `LineChart` draws no band and no free-standing dots; a promotion
 * candidate once a second page wants a forecast band.
 */
import React from 'react';

import { CHART_FONT_PX, WEIGHT_CHART_COLORS as C } from './chart-colors.js';
import type { MilestoneMark, PlacedText, TrendChartModel } from './trend-chart-model.js';

/** A label with a halo in the card's colour, so it stays legible where it crosses the data. */
function Label(props: { at: PlacedText; fill?: string; bold?: boolean }): React.JSX.Element {
  return (
    <text
      x={props.at.x}
      y={props.at.y}
      textAnchor={props.at.anchor}
      fill={props.fill ?? C.label}
      fontSize={CHART_FONT_PX}
      fontWeight={props.bold === true ? 700 : 400}
      stroke={C.plane}
      strokeWidth={4}
      strokeLinejoin="round"
      paintOrder="stroke"
    >
      {props.at.text}
    </text>
  );
}

function Axes(props: { model: TrendChartModel }): React.JSX.Element {
  const { plot, yTicks, xTicks, height } = props.model;
  return (
    <g data-testid="weight-chart-axes">
      {yTicks.map((t) => (
        <line
          key={`y${t.label.text}`}
          x1={plot.left}
          x2={plot.right}
          y1={t.y}
          y2={t.y}
          stroke={C.grid}
        />
      ))}
      {xTicks.map((t) => (
        <text
          key={`x${String(t.x)}`}
          x={t.x}
          y={height - 6}
          textAnchor="middle"
          fill={C.label}
          fontSize={CHART_FONT_PX}
        >
          {t.label}
        </text>
      ))}
    </g>
  );
}

function Milestone(props: { mark: MilestoneMark; plot: TrendChartModel['plot'] }) {
  const { mark, plot } = props;
  return (
    <g data-testid={`weight-chart-milestone-${mark.id}`}>
      <line
        x1={plot.left}
        x2={plot.right}
        y1={mark.y}
        y2={mark.y}
        stroke={C.milestone}
        strokeWidth={1.5}
      />
      {mark.label !== null && <Label at={mark.label} fill={C.milestoneText} bold />}
      {mark.crossing !== null && (
        <g data-testid="weight-chart-crossing">
          <circle
            cx={mark.crossing.x}
            cy={mark.crossing.y}
            r={6}
            fill={C.plane}
            stroke={C.series}
            strokeWidth={2.5}
          />
          {mark.crossing.label !== null && <Label at={mark.crossing.label} fill={C.strong} bold />}
        </g>
      )}
    </g>
  );
}

function Projection(props: { model: TrendChartModel }): React.JSX.Element | null {
  const { projection } = props.model;
  if (projection === null) return null;
  return (
    <g data-testid="weight-chart-projection">
      <path d={projection.band} fill={C.series} opacity={0.18} data-testid="weight-chart-band" />
      <path
        d={projection.centre}
        fill="none"
        stroke={C.series}
        strokeWidth={2.5}
        strokeDasharray="7 6"
      />
    </g>
  );
}

function Water(props: { model: TrendChartModel; patternId: string }) {
  const { water, plot } = props.model;
  if (water === null) return null;
  return (
    <g data-testid="weight-chart-water">
      <rect
        x={water.x}
        y={plot.top}
        width={water.width}
        height={plot.bottom - plot.top}
        fill={`url(#${props.patternId})`}
      />
      <Label at={water.label} />
    </g>
  );
}

function Settling(props: { model: TrendChartModel }) {
  const { settling, plot } = props.model;
  if (settling === null) return null;
  return (
    <g data-testid="weight-chart-settling">
      <rect
        x={settling.x}
        y={plot.top}
        width={settling.width}
        height={plot.bottom - plot.top}
        fill={C.series}
        fillOpacity={0.06}
        stroke={C.series}
        strokeOpacity={0.3}
        strokeDasharray="3 3"
      />
      <Label at={settling.label} />
    </g>
  );
}

function DailySpread(props: { model: TrendChartModel }): React.JSX.Element {
  return (
    <g>
      {props.model.dailySpread.map((d, i) => (
        <path key={i} d={d} fill={C.series} opacity={0.08} data-testid="weight-chart-spread" />
      ))}
    </g>
  );
}

function Today(props: { model: TrendChartModel }): React.JSX.Element {
  const { today, plot } = props.model;
  return (
    <g data-testid="weight-chart-today">
      <line
        x1={today.x}
        x2={today.x}
        y1={plot.top}
        y2={plot.bottom}
        stroke={C.dot}
        strokeDasharray="3 4"
      />
      <Label at={today.label} />
    </g>
  );
}

function Readings(props: { model: TrendChartModel }): React.JSX.Element {
  const { dots, dotRadius, trendPaths, weeklyPaths } = props.model;
  return (
    <g>
      {dots.map((d, i) => (
        <circle
          key={i}
          cx={d.x}
          cy={d.y}
          r={dotRadius}
          fill={C.dot}
          opacity={0.8}
          data-testid="weight-chart-dot"
        />
      ))}
      {weeklyPaths.map((d, i) => (
        <path
          key={`w${String(i)}`}
          d={d}
          fill="none"
          stroke={C.series}
          strokeWidth={2}
          strokeDasharray="2 4"
          strokeLinecap="round"
          data-testid="weight-chart-weekly"
        />
      ))}
      {trendPaths.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="none"
          stroke={C.series}
          strokeWidth={3}
          strokeLinejoin="round"
          data-testid="weight-chart-trend"
        />
      ))}
    </g>
  );
}

/** A clinic scale's own grey line and rings; it never meets the home series. */
function Clinic(props: { model: TrendChartModel }): React.JSX.Element {
  const { paths, points } = props.model.clinic;
  return (
    <g data-testid="weight-chart-clinic">
      {paths.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="none"
          stroke={C.clinic}
          strokeWidth={1.5}
          data-testid="weight-chart-clinic-line"
        />
      ))}
      {points.map((p, i) => (
        <circle
          key={i}
          cx={p.x}
          cy={p.y}
          r={props.model.ringRadius}
          fill={p.hollow ? C.plane : C.clinic}
          stroke={C.clinic}
          strokeWidth={1.2}
          data-testid={p.hollow ? 'weight-chart-month-only' : 'weight-chart-clinic-point'}
        />
      ))}
    </g>
  );
}

/** Home readings with a month-only date: hollow, since their day is not known. */
function MonthOnly(props: { model: TrendChartModel }): React.JSX.Element {
  return (
    <g>
      {props.model.monthOnlyDots.map((d, i) => (
        <circle
          key={i}
          cx={d.x}
          cy={d.y}
          r={props.model.ringRadius}
          fill={C.plane}
          stroke={C.dot}
          strokeWidth={1.5}
          data-testid="weight-chart-month-only"
        />
      ))}
    </g>
  );
}

export function WeightTrendChart(props: { model: TrendChartModel; label: string }) {
  const { model } = props;
  const clipId = 'weight-chart-plot';
  const hatchId = 'weight-chart-hatch';
  const { plot } = model;
  return (
    <svg
      role="img"
      aria-label={props.label}
      width={model.width}
      height={model.height}
      viewBox={`0 0 ${String(model.width)} ${String(model.height)}`}
      style={{ display: 'block', overflow: 'visible' }}
      data-testid="weight-trend-chart"
    >
      <defs>
        <clipPath id={clipId}>
          <rect
            x={plot.left}
            y={plot.top}
            width={plot.right - plot.left}
            height={plot.bottom - plot.top}
          />
        </clipPath>
        <pattern
          id={hatchId}
          width={8}
          height={8}
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line x1={0} y1={0} x2={0} y2={8} stroke={C.dot} strokeWidth={1} opacity={0.35} />
        </pattern>
      </defs>
      <Axes model={model} />
      <g clipPath={`url(#${clipId})`}>
        <Water model={model} patternId={hatchId} />
        <Settling model={model} />
        <DailySpread model={model} />
        <Projection model={model} />
        {model.planned !== null && (
          <path
            d={model.planned}
            fill="none"
            stroke={C.planned}
            strokeWidth={1}
            data-testid="weight-chart-planned"
          />
        )}
        <Clinic model={model} />
        <Readings model={model} />
        <MonthOnly model={model} />
      </g>
      <Today model={model} />
      <g data-testid="weight-chart-value-ticks">
        {model.yTicks.map((t) => (
          <Label key={t.label.text} at={t.label} />
        ))}
      </g>
      {model.milestones.map((m) => (
        <Milestone key={m.id} mark={m} plot={plot} />
      ))}
    </svg>
  );
}
