/**
 * The `#/weight` body-scan chart (VW-1100): weight, fat and lean mass, and waist on one time
 * axis. Draws `buildLabChart`'s positions; nothing joins two tests.
 */
import React from 'react';

import { WEIGHT_CHART_COLORS as C, LAB_COLORS } from './chart-colors.js';
import type { LabChartModel, MassMark, Panel } from './lab-chart-model.js';
import type { PlacedText } from './trend-chart-model.js';

function Text(props: { at: PlacedText; fill?: string; size?: number }) {
  return (
    <text
      x={props.at.x}
      y={props.at.y}
      textAnchor={props.at.anchor}
      fill={props.fill ?? C.label}
      fontSize={props.size ?? 11}
      stroke={C.plane}
      strokeWidth={3}
      strokeLinejoin="round"
      paintOrder="stroke"
    >
      {props.at.text}
    </text>
  );
}

function PanelTicks(props: { panel: Panel }) {
  return (
    <>
      {props.panel.ticks.map((t, i) => (
        <Text key={i} at={t} />
      ))}
    </>
  );
}

function MassPoint(props: { x: number; mark: MassMark; colour: string; hollow: boolean }) {
  const { x, mark, colour } = props;
  return (
    <g data-testid="weight-lab-mass">
      <rect
        x={x - 8}
        y={mark.accuracy.top}
        width={16}
        height={mark.accuracy.bottom - mark.accuracy.top}
        rx={2}
        fill={colour}
        opacity={0.3}
        data-testid="weight-lab-accuracy"
      />
      <path
        d={`M${String(x - 6)} ${String(mark.repeat.top)}h12M${String(x)} ${String(mark.repeat.top)}V${String(mark.repeat.bottom)}M${String(x - 6)} ${String(mark.repeat.bottom)}h12`}
        stroke={colour}
        strokeWidth={2.5}
        data-testid="weight-lab-repeat"
      />
      <circle
        cx={x}
        cy={mark.y}
        r={3}
        fill={props.hollow ? C.plane : colour}
        stroke={colour}
        strokeWidth={1.5}
      />
      <Text at={mark.label} fill={colour} />
    </g>
  );
}

function WeightPanel(props: { model: LabChartModel }) {
  const { weightPanel, massPanel } = props.model;
  return (
    <g data-testid="weight-lab-weight-panel">
      <PanelTicks panel={weightPanel} />
      {weightPanel.trendPaths.map((d, i) => (
        <path key={i} d={d} fill="none" stroke={C.series} strokeWidth={2} />
      ))}
      {massPanel.tests.map((t, i) => (
        <rect
          key={i}
          x={t.x - 4}
          y={t.weightY - 4}
          width={8}
          height={8}
          transform={`rotate(45 ${String(t.x)} ${String(t.weightY)})`}
          fill={t.hollow ? C.plane : LAB_COLORS.fat}
          stroke={LAB_COLORS.fat}
          data-testid="weight-lab-scale-weight"
        />
      ))}
    </g>
  );
}

function MassPanel(props: { model: LabChartModel }) {
  const panel = props.model.massPanel;
  return (
    <g data-testid="weight-lab-mass-panel">
      <PanelTicks panel={panel} />
      <Text at={panel.leanLabel} fill={LAB_COLORS.lean} />
      <Text at={panel.fatLabel} fill={LAB_COLORS.fat} />
      {panel.tests.map((t, i) => (
        <g key={i} data-testid="weight-lab-test">
          <MassPoint x={t.x} mark={t.lean} colour={LAB_COLORS.lean} hollow={t.hollow} />
          <MassPoint x={t.x} mark={t.fat} colour={LAB_COLORS.fat} hollow={t.hollow} />
        </g>
      ))}
    </g>
  );
}

function WaistPanel(props: { panel: NonNullable<LabChartModel['waistPanel']> }) {
  const { panel } = props;
  return (
    <g data-testid="weight-lab-waist-panel">
      <PanelTicks panel={panel} />
      {panel.meanPaths.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="none"
          stroke={C.series}
          strokeWidth={2}
          data-testid="weight-lab-waist-mean"
        />
      ))}
      {panel.dots.map((d, i) => (
        <circle key={i} cx={d.x} cy={d.y} r={3} fill="none" stroke={C.series} strokeWidth={1.5} />
      ))}
    </g>
  );
}

export function LabChart(props: { model: LabChartModel }): React.JSX.Element {
  const { model } = props;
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
          stroke={C.grid}
          strokeDasharray="3 4"
        />
      ))}
      <WeightPanel model={model} />
      <MassPanel model={model} />
      {model.waistPanel !== null && <WaistPanel panel={model.waistPanel} />}
      {model.xLabels.map((l, i) => (
        <Text key={i} at={l} />
      ))}
    </svg>
  );
}
