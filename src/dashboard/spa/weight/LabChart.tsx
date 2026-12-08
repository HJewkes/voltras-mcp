/**
 * The `#/weight` body-scan chart (VW-1100): weight, fat and lean mass, and waist as three
 * titled bands on one time axis. Draws `buildLabChart`'s positions; nothing joins two tests.
 */
import React from 'react';

import { WEIGHT_CHART_COLORS as C, LAB_COLORS } from './chart-colors.js';
import type { GridLine } from './lab-chart-axes.js';
import type { LabChartModel, WaistBand, WeightBand } from './lab-chart-model.js';
import { CHANGE_FONT_PX, type MassBand, type MassMark } from './lab-mass-band.js';
import type { PlacedText } from './trend-chart-model.js';

function Text(props: { at: PlacedText; fill?: string; size?: number; bold?: boolean }) {
  return (
    <text
      x={props.at.x}
      y={props.at.y}
      textAnchor={props.at.anchor}
      fill={props.fill ?? C.label}
      fontSize={props.size ?? 11}
      fontWeight={props.bold === true ? 600 : undefined}
      stroke={C.plane}
      strokeWidth={3}
      strokeLinejoin="round"
      paintOrder="stroke"
    >
      {props.at.text}
    </text>
  );
}

function Grid(props: { lines: GridLine[]; left: number; right: number }) {
  return (
    <>
      {props.lines.map((g, i) => (
        <g key={i}>
          <line x1={props.left} x2={props.right} y1={g.y} y2={g.y} stroke={C.grid} />
          <Text at={g.label} />
        </g>
      ))}
    </>
  );
}

function MassPoint(props: { x: number; mark: MassMark; colour: string; hollow: boolean }) {
  const { x, mark, colour } = props;
  return (
    <g data-testid="weight-lab-mass">
      <rect
        x={x - 9}
        y={mark.accuracy.top}
        width={18}
        height={mark.accuracy.bottom - mark.accuracy.top}
        rx={2}
        fill={colour}
        opacity={0.18}
        data-testid="weight-lab-accuracy"
      />
      <rect
        x={x - 2}
        y={mark.repeat.top}
        width={4}
        height={mark.repeat.bottom - mark.repeat.top}
        fill={colour}
        data-testid="weight-lab-repeat"
      />
      <circle
        cx={x}
        cy={mark.y}
        r={2.5}
        fill={props.hollow ? C.plane : colour}
        stroke={props.hollow ? colour : C.plane}
        strokeWidth={1}
      />
      <Text at={mark.label} fill={colour} />
    </g>
  );
}

function WeightBandView(props: { band: WeightBand; left: number; right: number }) {
  const { band } = props;
  return (
    <g data-testid="weight-lab-weight-band">
      <Text at={band.title} fill={C.strong} size={12} bold />
      <Grid lines={band.grid} left={props.left} right={props.right} />
      {band.trendPaths.map((d, i) => (
        <path key={i} d={d} fill="none" stroke={C.series} strokeWidth={2} />
      ))}
      {band.scaleWeights.map((p, i) => (
        <rect
          key={i}
          x={p.x - 4}
          y={p.y - 4}
          width={8}
          height={8}
          transform={`rotate(45 ${String(p.x)} ${String(p.y)})`}
          fill={LAB_COLORS.fat}
          data-testid="weight-lab-scale-weight"
        />
      ))}
    </g>
  );
}

function MassBandView(props: { band: MassBand; left: number; right: number }) {
  const { band } = props;
  return (
    <g data-testid="weight-lab-mass-band">
      <Text at={band.title} fill={C.strong} size={12} bold />
      {band.rows.map((row, i) => (
        <g key={i} data-testid="weight-lab-mass-row">
          <Grid lines={row.grid} left={props.left} right={props.right} />
          {row.name !== null && <Text at={row.name} />}
        </g>
      ))}
      {band.tests.map((t, i) => (
        <g key={i} data-testid="weight-lab-test">
          <MassPoint x={t.x} mark={t.lean} colour={LAB_COLORS.lean} hollow={t.hollow} />
          <MassPoint x={t.x} mark={t.fat} colour={LAB_COLORS.fat} hollow={t.hollow} />
        </g>
      ))}
      {band.changes?.map((c, i) => (
        <g key={i} data-testid="weight-lab-change">
          {c.lines.map((line, k) => (
            <Text key={k} at={line} fill={k === 0 ? C.label : C.strong} size={CHANGE_FONT_PX} />
          ))}
        </g>
      ))}
    </g>
  );
}

function WaistBandView(props: { band: WaistBand; left: number; right: number }) {
  const { band } = props;
  return (
    <g data-testid="weight-lab-waist-band">
      <Text at={band.title} fill={C.strong} size={12} bold />
      <Grid lines={band.grid} left={props.left} right={props.right} />
      {band.meanPaths.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="none"
          stroke={C.series}
          strokeWidth={2}
          data-testid="weight-lab-waist-mean"
        />
      ))}
      {band.dots.map((d, i) => (
        <circle key={i} cx={d.x} cy={d.y} r={3} fill="none" stroke={C.series} strokeWidth={1.5} />
      ))}
    </g>
  );
}

export function LabChart(props: { model: LabChartModel }): React.JSX.Element {
  const { model } = props;
  const span = { left: model.plotLeft, right: model.plotRight };
  return (
    <svg
      role="img"
      aria-label="Body-scan tests as fat and lean mass, with weight and waist"
      width={model.width}
      height={model.height}
      viewBox={`0 0 ${String(model.width)} ${String(model.height)}`}
      style={{ display: 'block', overflow: 'visible' }}
      data-testid="weight-lab-chart"
    >
      {model.testLines.map((l, i) => (
        <line
          key={i}
          x1={l.x}
          x2={l.x}
          y1={l.top}
          y2={l.bottom}
          stroke={C.dot}
          strokeDasharray="2 4"
          opacity={0.6}
        />
      ))}
      <WeightBandView band={model.weightBand} {...span} />
      <MassBandView band={model.massBand} {...span} />
      {model.waistBand !== null && <WaistBandView band={model.waistBand} {...span} />}
      {model.xLabels.map((l, i) => (
        <Text key={i} at={l} />
      ))}
    </svg>
  );
}
