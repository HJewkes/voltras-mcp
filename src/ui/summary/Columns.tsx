import React from 'react';
import { View } from 'react-native';

/** The column that takes what the fixed ones leave. */
export const REST = 'rest';
export type ColumnWidth = number | typeof REST;

const cellStyle = (width: ColumnWidth): { flex: number; minWidth: number } | { width: number } =>
  width === REST ? { flex: 1, minWidth: 0 } : { width };

/** One row of a table: each child in the column it lines up with. */
export function Columns(props: {
  widths: readonly ColumnWidth[];
  align?: 'center' | 'flex-end';
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <View style={{ flexDirection: 'row', flexGrow: 1, alignItems: props.align }}>
      {React.Children.toArray(props.children).map((cell, i) => (
        <View key={i} style={cellStyle(props.widths[i])}>
          {cell}
        </View>
      ))}
    </View>
  );
}
