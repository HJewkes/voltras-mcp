import { type ReactElement } from 'react';
import { Text } from 'react-native';
import { useOnSurfaceColor } from '@titan-design/react-ui';

/** Text at a size that can be read at a rack. `isTitle` is titan's heading font. */
export function Words({
  size = 16,
  isDim = false,
  isBold = false,
  isTitle = false,
  lines,
  children,
}: {
  size?: number;
  isDim?: boolean;
  isBold?: boolean;
  isTitle?: boolean;
  /** The most lines before it is cut off. */
  lines?: number;
  children: string;
}): ReactElement {
  const color = useOnSurfaceColor(isDim ? 'secondary' : 'primary');
  return (
    <Text
      className={isTitle ? 'font-heading' : 'font-body'}
      {...(lines === undefined ? {} : { numberOfLines: lines })}
      style={{
        color,
        fontSize: size,
        lineHeight: Math.round(size * 1.28),
        fontWeight: isTitle || isBold ? '700' : '400',
      }}
    >
      {children}
    </Text>
  );
}
