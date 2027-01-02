import { type ReactElement } from 'react';
import { View } from 'react-native';
import { Checkbox } from '@titan-design/react-ui';

import { Words } from './Words';

interface ChecklistProps<T extends string> {
  label: string;
  /** Draws the label above the list, for one of several. */
  hasLabel?: boolean;
  options: readonly { value: T; label: string; spoken?: string }[];
  value: readonly T[];
  onPick: (value: T) => void;
}

/** titan's Checkbox, one under the other, for a choice that is too long for one row. */
export function Checklist<T extends string>(props: ChecklistProps<T>): ReactElement {
  const { label, hasLabel = false, options, value, onPick } = props;
  return (
    <View role="group" accessibilityLabel={label}>
      {hasLabel && (
        <Words size={15} isDim>
          {label}
        </Words>
      )}
      {options.map((option) => (
        <Checkbox
          key={option.value}
          size="lg"
          label={option.label}
          accessibilityLabel={option.spoken ?? option.label}
          isChecked={value.includes(option.value)}
          onCheckedChange={() => onPick(option.value)}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}
        />
      ))}
    </View>
  );
}
