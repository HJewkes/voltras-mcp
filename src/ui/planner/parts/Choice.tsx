import { type ReactElement } from 'react';
import { View } from 'react-native';
import { Chip } from '@titan-design/react-ui';

interface ChoiceOption<T extends string | number> {
  value: T;
  label: string;
  /** What a screen reader says when the label alone could be taken for something else. */
  spoken?: string;
}
interface ChoiceProps<T extends string | number> {
  options: readonly ChoiceOption<T>[];
  /** A list when more than one can be on. `null`: nothing picked yet. */
  value: T | readonly T[] | null;
  onPick: (value: T) => void;
  label: string;
  /** The options share the whole width, and never run over into a second row. */
  isOneRow?: boolean;
}

const SHARED = { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 4 } as const;

/** One choice out of a few: titan's Chip in a row, as it has no segmented control. */
export function Choice<T extends string | number>(props: ChoiceProps<T>): ReactElement {
  const { options, value, onPick, label, isOneRow = false } = props;
  const isOn = (one: T): boolean => (Array.isArray(value) ? value.includes(one) : value === one);
  return (
    <View
      role="group"
      accessibilityLabel={label}
      style={{ flexDirection: 'row', flexWrap: isOneRow ? 'nowrap' : 'wrap', gap: 8 }}
    >
      {options.map((option) => (
        <Chip
          key={option.value}
          size="lg"
          variant={isOn(option.value) ? 'solid' : 'outline'}
          color={isOn(option.value) ? 'primary' : 'default'}
          isSelected={isOn(option.value)}
          onPress={() => onPick(option.value)}
          accessibilityLabel={option.spoken ?? option.label}
          style={{ minHeight: 44, ...(isOneRow ? SHARED : {}) }}
        >
          {option.label}
        </Chip>
      ))}
    </View>
  );
}
