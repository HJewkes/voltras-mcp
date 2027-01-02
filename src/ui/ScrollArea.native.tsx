import { type ReactElement } from 'react';
import { ScrollView } from 'react-native';

import type { ScrollAreaProps } from './ScrollArea';

export function ScrollArea({ style, testID, children }: ScrollAreaProps): ReactElement {
  return (
    <ScrollView testID={testID} style={style}>
      {children}
    </ScrollView>
  );
}
