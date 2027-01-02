import React from 'react';
import { View } from 'react-native';
import {
  InfoIcon,
  TipTrigger,
  Typography,
  useOnSurfaceColor,
  type TypographyVariant,
} from '@titan-design/react-ui';

import { TOUCH_TARGET_PX } from '../../dashboard/spa/checkin/CheckinSteps';
import { SPACE } from '../../dashboard/spa/planner/design';

/**
 * A short visible label with its explanation behind a tip. titan's design floor
 * keeps explanatory sentences off the page, so every `*Tip` fragment and every
 * line of server prose on this page reaches the lifter through one of these.
 */
export function TipLabel(props: {
  label: string;
  tip: string;
  variant?: TypographyVariant;
  /** `touch` gives the label a full-size tap area without growing its text. */
  size?: 'touch';
}): React.JSX.Element {
  const ink = useOnSurfaceColor('secondary');
  return (
    <TipTrigger label={props.label} content={<Typography variant="body2">{props.tip}</Typography>}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: SPACE.xxs,
          minHeight: props.size === 'touch' ? TOUCH_TARGET_PX : undefined,
        }}
      >
        <Typography variant={props.variant ?? 'body2'} color="secondary" style={{ flexShrink: 1 }}>
          {props.label}
        </Typography>
        <InfoIcon size={14} color={ink} />
      </View>
    </TipTrigger>
  );
}
