// A question whose choices do not fit in one row: a row with the picks in short, and all in a sheet.

import type { ReactNode } from 'react';
import { Act } from '../../../src/ui/planner/parts/Act';
import { OpenRow } from '../../../src/ui/planner/parts/OpenRow';
import { Sheet } from '../../../src/ui/planner/parts/Sheet';
import { NotSaved } from './Notices';
import type { Answering } from './use-answer';

export type SheetName = 'first' | 'weights' | 'attachments' | 'avoid';

/** The one sheet that may be open, and how the answers given in it went. */
export interface Sheets {
  readonly open: SheetName | null;
  readonly setOpen: (name: SheetName | null) => void;
  readonly answering: Answering;
}

interface PickRowProps {
  name: SheetName;
  title: string;
  summary: string | null;
  /** What is still to be answered. */
  open?: string | null;
  isTitle?: boolean;
  sheets: Sheets;
  /** What the sheet holds. */
  children: ReactNode;
}
export function PickRow({ name, title, children, sheets, ...row }: PickRowProps) {
  const close = (): void => sheets.setOpen(null);
  return (
    <>
      <OpenRow title={title} {...row} onPress={() => sheets.setOpen(name)} />
      <Sheet
        title={title}
        isOpen={sheets.open === name}
        onClose={close}
        footer={
          <Act tone="main" onPress={close}>
            Done
          </Act>
        }
      >
        <NotSaved answering={sheets.answering} />
        {children}
      </Sheet>
    </>
  );
}
