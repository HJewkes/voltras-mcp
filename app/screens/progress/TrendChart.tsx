import { LineChart } from '@titan-design/react-ui/line-chart';
import type { ReactElement } from 'react';
import { shortDate } from '../../../src/ui/planner/dates';
import type { ChartPoint } from './chart-points';
import { Measured } from './layout';

/** Noon, so that no time zone can move a day. */
const noon = (day: string): Date => new Date(`${day}T12:00:00Z`);
const dayOf = (x: number | Date): string => new Date(x).toISOString().slice(0, 10);

/** titan's line chart over dates. A point without a number leaves the line open. */
export function TrendChart(props: {
  name: string;
  /** Stands at the end of the line. */
  label: string;
  color?: 'brand-primary';
  unit: string;
  points: readonly ChartPoint[];
  height: number;
}): ReactElement {
  const { name, label, color, unit, points, height } = props;
  const series = [
    {
      id: 'trend',
      label,
      ...(color === undefined ? {} : { color }),
      points: points.map(({ on, lbs }) => ({ x: noon(on), y: lbs })),
    },
  ];
  return (
    <Measured height={height}>
      {(width) => (
        <LineChart
          {...{ width, height, unit, series }}
          size="compact"
          metricLabel={name}
          xScale="time"
          formatX={(x) => shortDate(dayOf(x))}
          showLegend={false}
          animate={false}
        />
      )}
    </Measured>
  );
}
