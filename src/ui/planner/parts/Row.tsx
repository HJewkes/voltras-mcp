import { type ReactElement, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { ChevronRightIcon, getSemanticColors } from '@titan-design/react-ui';

const t = getSemanticColors('dark');

interface RowProps {
  /** Without it, the row is only read. */
  onPress?: () => void;
  label: string;
  isPicked?: boolean;
  /** No line under the last row. */
  isLast?: boolean;
  children: ReactNode;
}

/** A row that opens something. */
export function Row({ onPress, label, isPicked = false, isLast = false, children }: RowProps) {
  const picked = { backgroundColor: t['brand-primary-subtle'], borderRadius: 8 };
  const body: ReactElement = (
    <View
      style={{
        ...{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
        ...{ paddingVertical: 10, paddingHorizontal: isPicked ? 10 : 0 },
        ...{ borderBottomWidth: isLast ? 0 : 1, borderColor: t['hairline-default'] },
        ...(isPicked ? picked : {}),
      }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>{children}</View>
      {onPress !== undefined && <ChevronRightIcon size={18} color={t['text-tertiary']} />}
    </View>
  );
  if (onPress === undefined) return body;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: isPicked }}
    >
      {body}
    </Pressable>
  );
}
