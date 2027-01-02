import { type ReactElement } from 'react';
import { Pill, type PillTone } from '@titan-design/react-ui';

/** A word or two beside something. */
export function Tag({
  children,
  tone = 'neutral',
}: {
  children: string;
  tone?: PillTone;
}): ReactElement {
  return (
    <Pill size="sm" variant="subtle" tone={tone}>
      {children}
    </Pill>
  );
}
