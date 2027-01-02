import React from 'react';
import { TrendingDownIcon, TrendingUpIcon, Typography } from '@titan-design/react-ui';
import { VelocityStrip } from '@titan-design/react-ui/workout';

import type { MassUnit } from '../../../../ui/live/mass';
import { formatWeightLbs } from '../planner-model';
import { repFacts, type CardRow } from '../session-card-model';
import { SPACE, TABULAR } from '../design';

interface RowsProps {
  rows: readonly CardRow[];
  displayUnit: MassUnit;
  isOpen: boolean;
}

/** The longest name the narrow column holds is "Warm-up"; "Not scored" needs more. */
const SHORT_NAME_LENGTH = 7;
const LONG_NAME_WIDTH = 84;

function nameWidth(rows: readonly CardRow[], short: number): number {
  return rows.some((row) => row.name.length > SHORT_NAME_LENGTH) ? LONG_NAME_WIDTH : short;
}

/**
 * The phone's load column by its longest text: "80 lb total", "120 lb total", "40 lb, one unit".
 * "each" is as wide as a word one letter longer, so "105 lb each" needs the middle width.
 */
function loadWidth(rows: readonly CardRow[]): number {
  const longest = Math.max(
    ...rows.map(({ load }) => load.length + (load.endsWith(' each') ? 1 : 0)),
  );
  if (longest <= 11) return 82;
  return longest <= 12 ? 96 : 120;
}

/** iPad and Mac: a set's figures, with its reps as a strip under them. */
export function StackedRows(props: RowsProps & { isWide: boolean }): React.JSX.Element {
  const { rows, isWide } = props;
  const columns = `${nameWidth(rows, 78)}px 68px minmax(0,1fr) ${isWide ? '88px 88px 72px' : '60px'}`;
  const heads = ['Set', 'Reps', 'Load', ...(isWide ? ['Best m/s', 'Est. max'] : []), 'Slowed'];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.xs, paddingTop: SPACE.xs }}>
      <Heads columns={columns} heads={heads} firstRight={3} />
      {rows.map((row) => (
        <div
          key={row.id}
          data-testid="summary-set"
          style={{ display: 'flex', flexDirection: 'column', gap: SPACE.xxs }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: columns, alignItems: 'center' }}>
            <Name row={row} />
            <Reps row={row} text={`${row.reps}`} />
            <Load row={row} />
            {isWide && <Figure>{row.bestMps === null ? '—' : row.bestMps.toFixed(2)}</Figure>}
            {isWide && <Figure>{formatWeightLbs(row.e1rm, props.displayUnit)}</Figure>}
            <Slowed row={row} />
          </div>
          {row.speeds.length > 0 && !props.isOpen && (
            <VelocityStrip variant="compact" height={8} velocities={row.speeds} barColor="loss" />
          )}
          {row.speeds.length > 0 && props.isOpen && (
            <>
              <RepBars speeds={row.speeds} height={56} />
              <Facts row={row} displayUnit={props.displayUnit} />
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/** Phone: one line per set, the reps drawn as bars inside it. */
export function LineRows(props: RowsProps): React.JSX.Element {
  const { rows, isOpen } = props;
  const columns = `${nameWidth(rows, 66)}px ${loadWidth(rows)}px 52px minmax(0,1fr) 52px`;
  const hasBars = rows.some((row) => row.speeds.length > 0);
  const heads = ['Set', 'Load', 'Reps', hasBars ? 'Each rep' : '', 'Slowed'];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', paddingTop: SPACE.xxs }}>
      <Heads columns={columns} heads={heads} firstRight={4} />
      {rows.map((row) => (
        <div
          key={row.id}
          data-testid="summary-set"
          style={{
            display: 'grid',
            gridTemplateColumns: columns,
            alignItems: isOpen ? 'end' : 'center',
            minHeight: 28,
            paddingBottom: isOpen ? SPACE.xs : 0,
          }}
        >
          <Name row={row} isLine />
          <Load row={row} />
          <Reps row={row} text={`×${row.reps}`} />
          {row.speeds.length > 0 ? (
            <RepBars speeds={row.speeds} height={isOpen ? 48 : 18} />
          ) : (
            <span />
          )}
          <Slowed row={row} />
          {isOpen && row.speeds.length > 0 && (
            <div style={{ gridColumn: '1 / -1' }}>
              <Facts row={row} displayUnit={props.displayUnit} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function Heads(props: {
  columns: string;
  heads: readonly string[];
  /** The first column whose figures sit to the right. */
  firstRight: number;
}): React.JSX.Element {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: props.columns }}>
      {props.heads.map((head, i) => (
        <Typography
          key={head}
          variant="caption"
          color="secondary"
          numberOfLines={1}
          style={{ fontWeight: '600', textAlign: i >= props.firstRight ? 'right' : 'left' }}
        >
          {head}
        </Typography>
      ))}
    </div>
  );
}

const inkOf = (row: CardRow): 'primary' | 'secondary' => (row.isWorking ? 'primary' : 'secondary');

/** A line keeps the name quiet beside its load; a stacked row leads with it. */
function Name(props: { row: CardRow; isLine?: boolean }): React.JSX.Element {
  const isLead = props.row.isWorking && props.isLine !== true;
  return (
    <Typography
      variant={isLead ? 'body1' : 'body2'}
      color={isLead ? 'primary' : 'secondary'}
      numberOfLines={1}
      style={{ ...TABULAR, fontWeight: props.isLine === true ? '400' : '600' }}
    >
      {props.row.name}
    </Typography>
  );
}

function Load(props: { row: CardRow }): React.JSX.Element {
  return (
    <Typography
      variant="body1"
      color={inkOf(props.row)}
      numberOfLines={1}
      style={{ ...TABULAR, fontWeight: '600' }}
    >
      {props.row.load}
    </Typography>
  );
}

function Reps(props: { row: CardRow; text: string }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.xxs }}>
      <Typography
        variant="body1"
        color={inkOf(props.row)}
        style={{ ...TABULAR, fontWeight: '700' }}
      >
        {props.text}
      </Typography>
      <RepMark mark={props.row.mark} />
    </div>
  );
}

/** An arrow beside the reps: up at the top of the planned range, down when short of it. */
function RepMark(props: { mark: CardRow['mark'] }): React.JSX.Element | null {
  if (props.mark === 'over')
    return (
      <span role="img" aria-label="top of the plan" style={{ display: 'inline-flex' }}>
        <TrendingUpIcon size={14} />
      </span>
    );
  if (props.mark === 'under')
    return (
      <span role="img" aria-label="short of the plan" style={{ display: 'inline-flex' }}>
        <TrendingDownIcon size={14} />
      </span>
    );
  return null;
}

function Slowed(props: { row: CardRow }): React.JSX.Element {
  const { lossPct } = props.row;
  return <Figure>{lossPct === null ? '—' : `${Math.round(lossPct)}%`}</Figure>;
}

function Figure(props: { children: string }): React.JSX.Element {
  return (
    <Typography
      variant="body2"
      color="secondary"
      numberOfLines={1}
      style={{ ...TABULAR, textAlign: 'right' }}
    >
      {props.children}
    </Typography>
  );
}

function RepBars(props: { speeds: number[]; height: number }): React.JSX.Element {
  return (
    <VelocityStrip
      variant="expanded"
      showNumbers={false}
      showInfo={false}
      showLossBands={false}
      height={props.height}
      velocities={props.speeds}
      barColor="loss"
    />
  );
}

function Facts(props: { row: CardRow; displayUnit: MassUnit }): React.JSX.Element {
  return (
    <Typography variant="body2" color="secondary" style={TABULAR}>
      {repFacts(props.row, props.displayUnit)}
    </Typography>
  );
}
