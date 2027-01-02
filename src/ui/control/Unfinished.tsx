import { type ReactElement } from 'react';
import { View } from 'react-native';
import { useStore } from 'zustand';

import type { UnfinishedWorkout } from '../../control/continue-workout.js';
import { CONNECT_LINES, WORKOUT_LINES as LINES } from '../../coach-copy/dashboard.js';
import { fillSlots } from '../../coach-copy/fill.js';
import { BigButton } from '../live/BigButton';
import { Row as ListRow } from '../planner/parts/Row';
import { Line } from './card-parts';
import { unfinishedTitle } from './unfinished-view';
import {
  count,
  Guarded,
  LIST,
  Question,
  START_PHONE,
  START_WIDE,
  startSize,
} from './WorkoutButtons';
import { ask, tapContinue, workoutStore } from './workout-taps';

interface Props {
  workout: UnfinishedWorkout;
  isPhone: boolean;
}
interface EndProps extends Props {
  /** In a row of its own, where the other buttons fill theirs. */
  isBelow: boolean;
}

/**
 * Continue, and End beside it, so that a unit which never comes back is not a dead end (VW-1282).
 * Continue keeps its place while a unit is missing, and `connect` is next to it.
 */
export function ContinueControl({
  workout,
  isPhone,
  isBelow,
  isPlanShown,
  hasUnit,
  notes,
  connect,
}: EndProps & {
  isPlanShown: boolean;
  hasUnit: boolean;
  notes: ReactElement;
  connect: ReactElement[];
}): ReactElement {
  const isSending = useStore(workoutStore, (s) => s.isSending);
  const size = startSize(isPhone, connect.length);
  const end = <EndUnfinishedButton {...{ workout, isPhone, isBelow }} />;
  const hint = hasUnit ? LINES.continueNoLoad : CONNECT_LINES.turnOn;
  return (
    <>
      <Told {...{ workout, isPhone, isPlanShown }} />
      {notes}
      <Guarded size={size} hint={LINES.unlockHint.text} below={isBelow ? end : null}>
        <BigButton
          label={LINES.continue.text}
          tone={workout.blocked === null ? 'brand' : 'neutral'}
          height={size.button}
          fontSize={size.buttonText}
          isDisabled={isSending || workout.blocked !== null}
          onPress={() => void tapContinue(workout.id)}
        />
        {connect}
        {!isBelow && end}
      </Guarded>
      <Line size={15} isDim>
        {(isSending ? LINES.sending : hint).text}
      </Line>
    </>
  );
}

function Told({ workout, isPhone, isPlanShown }: Props & { isPlanShown: boolean }): ReactElement {
  const small = isPhone ? 17 : 20;
  const sets = count(workout.setsDone, 'set');
  return (
    <View testID="unfinished-workout" style={{ gap: 4 }}>
      <Line size={isPhone ? 20 : 24} weight="700">
        {unfinishedTitle(workout, isPlanShown)}
      </Line>
      <Line size={small}>{fillSlots(LINES.askEndDetail.text, { sets })}</Line>
      {workout.mayHaveLostSet && <Line size={small}>{LINES.mayHaveLostSet.text}</Line>}
    </View>
  );
}

/** Over the buttons for the next workout, when the earlier one can only be ended. */
export function NeverEnded(): ReactElement {
  return <Line size={17}>{LINES.neverEnded.text}</Line>;
}

/** On a phone whose row is full it is a list row, which opens the same question. */
export function EndUnfinishedButton({ workout, isPhone, isBelow }: EndProps): ReactElement {
  const label = (workout.canContinue ? LINES.end : LINES.endEarlier).text;
  const press = (): void => ask({ kind: 'end', unfinishedId: workout.id });
  if (isPhone && isBelow) {
    return (
      <View style={{ flex: 1 }}>
        <ListRow label={label} isLast onPress={press}>
          <Line size={18} weight="700">
            {label}
          </Line>
        </ListRow>
      </View>
    );
  }
  const size = isBelow || isPhone ? LIST : START_WIDE;
  return (
    <BigButton
      label={label}
      height={isPhone ? START_PHONE.button : size.button}
      fontSize={size.buttonText}
      onPress={press}
    />
  );
}

export function EndUnfinishedQuestion({ workout, isPhone }: Props): ReactElement {
  return (
    <Question
      size={isPhone ? START_PHONE : START_WIDE}
      setsDone={count(workout.setsDone, 'set')}
      askEnd={(workout.canContinue ? LINES.askEnd : LINES.askEndEarlier).text}
    />
  );
}
