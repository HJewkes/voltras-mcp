import { type ReactElement } from 'react';
import { Text, useWindowDimensions, View } from 'react-native';
import { Chip, getSemanticColors, primitiveBreakpoints } from '@titan-design/react-ui';

import { Words } from './Words';

const t = getSemanticColors('dark');
/** On an iPad a cell stays about as wide as a button. */
const WIDEST = 150;

export interface CellOption<T extends string | number> {
  value: T;
  label: string;
  /** A word under the label, such as "easy". */
  note?: string;
  /** What a screen reader says when the label alone is not enough. */
  spoken?: string;
}
interface CellsProps<T extends string | number> {
  label: string;
  /** Draws the label above the row, where no title says it. */
  hasLabel?: boolean;
  options: readonly CellOption<T>[];
  /** Those that are on. Empty: not answered. */
  value: readonly T[];
  onPick: (value: T) => void;
  /** A longer label gets more of the row, where equal cells would be too tight for it. */
  isByLength?: boolean;
}

/**
 * A few choices as equal cells that always stay in one row. What does not fit in one row on a
 * phone is no button set: use an `OpenRow` and a sheet. titan's ChipGroup wraps or scrolls.
 */
export function Cells<T extends string | number>(props: CellsProps<T>): ReactElement {
  const { label, hasLabel = false, options, value, onPick, isByLength = false } = props;
  const isPhone = useWindowDimensions().width < primitiveBreakpoints.sm;
  return (
    <View style={{ gap: 6 }}>
      {hasLabel && (
        <Words size={14} isDim>
          {label}
        </Words>
      )}
      <View role="group" accessibilityLabel={label} style={{ flexDirection: 'row', gap: 6 }}>
        {options.map((option) => {
          const isOn = value.includes(option.value);
          return (
            <Chip
              key={option.value}
              size="lg"
              variant={isOn ? 'solid' : 'outline'}
              tone={isOn ? 'brand' : 'neutral'}
              isSelected={isOn}
              onPress={() => onPick(option.value)}
              accessibilityLabel={option.spoken ?? option.label}
              style={{
                ...(isByLength ? { flexGrow: 1 } : { flex: 1 }),
                ...{ minWidth: 0, minHeight: 48, justifyContent: 'center' },
                ...{ paddingHorizontal: isByLength ? 10 : 2, paddingVertical: 2 },
                ...(isPhone ? {} : { maxWidth: WIDEST }),
              }}
            >
              {option.note === undefined ? (
                option.label
              ) : (
                <WithNote label={option.label} note={option.note} isOn={isOn} />
              )}
            </Chip>
          );
        })}
      </View>
    </View>
  );
}

function WithNote({ label, note, isOn }: { label: string; note: string; isOn: boolean }) {
  const color = isOn ? t['on-brand-primary'] : t['text-secondary'];
  return (
    <View style={{ alignItems: 'center' }}>
      <Text className="font-sans" style={{ color, fontSize: 16, lineHeight: 19 }}>
        {label}
      </Text>
      <Text className="font-sans" style={{ color, fontSize: 12, lineHeight: 14 }}>
        {note}
      </Text>
    </View>
  );
}
