/**
 * The phone's milestone list under the chart (VW-1010): each milestone's full name, and its
 * reached date or projected span. The compact chart marks a milestone by its value alone.
 */
import React from 'react';
import { View } from 'react-native';
import { Typography } from '@titan-design/react-ui';

import { SPACE } from '../planner/design.js';
import type { MilestoneRow } from './weight-model.js';

export function MilestoneList(props: { rows: readonly MilestoneRow[] }): React.JSX.Element | null {
  if (props.rows.length === 0) return null;
  return (
    <View testID="weight-milestone-list" style={{ gap: SPACE.xxs }}>
      {props.rows.map((row) => (
        <View
          key={row.id}
          testID={`weight-milestone-row-${row.id}`}
          style={{ flexDirection: 'row', justifyContent: 'space-between', gap: SPACE.sm }}
        >
          <Typography variant="body2" style={{ flexShrink: 1 }}>
            {row.name}
          </Typography>
          {row.detail !== null && (
            <Typography variant="body2" color="secondary" style={{ flexShrink: 0 }}>
              {row.detail}
            </Typography>
          )}
        </View>
      ))}
    </View>
  );
}
