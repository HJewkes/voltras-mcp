import { type ReactElement } from 'react';
import { ScrollView } from 'react-native';
import { initialWindowMetrics } from 'react-native-safe-area-context';

import type { ScrollAreaProps } from './ScrollArea';

/** `flex: 1` would close a sheet up, because nothing above it has a height. */
const SHEET = { flexGrow: 0, flexShrink: 1 } as const;
const HOME_BAR_PX = initialWindowMetrics?.insets.bottom ?? 0;

export function ScrollArea({ style, testID, isInSheet, children }: ScrollAreaProps): ReactElement {
  return (
    <ScrollView
      testID={testID}
      style={isInSheet === true ? SHEET : style}
      contentContainerStyle={isInSheet === true ? { paddingBottom: HOME_BAR_PX } : undefined}
    >
      {children}
    </ScrollView>
  );
}
