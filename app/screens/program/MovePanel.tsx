import { useState } from 'react';
import { dayDate, weekdayName } from '../../../src/ui/planner/dates';
import { Act } from '../../../src/ui/planner/parts/Act';
import { useFrameSize } from '../../src/frame/sizes';
import { OneRow } from './Layout';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { WeekStrip } from '../../../src/ui/planner/parts/WeekStrip';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { DayAnswer, WorkoutView } from '../../../src/ui/planner/types';
import { moveNote } from './words';

interface MovePanelProps {
  view: WorkoutView;
  isSending: boolean;
  onSend: (answer: DayAnswer) => void;
  onCancel: () => void;
}

/** Pick a free day, or skip. It stays open until the plan itself has changed. */
export function MovePanel({ view, isSending, onSend, onCancel }: MovePanelProps) {
  const { day, week, today, freeDays } = view;
  const { dayId } = day;
  const isPhone = useFrameSize() === 'phone';
  const [to, setTo] = useState<string | null>(null);
  // A day that has filled up since the tap is no longer picked.
  const picked = freeDays.find(({ on }) => on === to) ?? null;
  return (
    <Panel tone="brand" title={`Move ${day.name}`} testID="move">
      <WeekStrip
        week={week}
        today={today}
        picked={picked?.on ?? null}
        freeDays={freeDays.map(({ on }) => on)}
        onPickFree={setTo}
      />
      <Words isDim size={15}>
        {moveNote(picked, freeDays)}
      </Words>
      <OneRow>
        <Act
          isTight={isPhone}
          tone="main"
          label={picked === null ? 'Move' : `Move to ${dayDate(picked.on)}`}
          isDisabled={picked === null || isSending}
          onPress={() => picked !== null && onSend({ kind: 'move_day', dayId, to: picked.on })}
        >
          {picked === null
            ? 'Move'
            : `Move to ${isPhone ? weekdayName(picked.on).slice(0, 3) : dayDate(picked.on)}`}
        </Act>
        {day.status !== 'skipped' && (
          <Act
            isTight={isPhone}
            isDisabled={isSending}
            onPress={() => onSend({ kind: 'skip_day', dayId })}
          >
            Skip it
          </Act>
        )}
        <Act isTight={isPhone} tone="quiet" onPress={onCancel}>
          Cancel
        </Act>
      </OneRow>
    </Panel>
  );
}
