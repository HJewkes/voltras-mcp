import { type ReactElement } from 'react';
import { View } from 'react-native';
import { useStore } from 'zustand';

import { LOAD_LINES as LINES } from '../../coach-copy/dashboard.js';
import type { UnitsQuestion } from '../../control/offered-load.js';
import type { UnitsJoined } from '../../plan/units-joined.js';
import { BigButton } from '../live/BigButton';
import { Line, Marked, Row } from './card-parts';
import { isLocked, lockStore } from './control-lock';
import type { Size } from './LoadCard';
import { refusalWords } from './load-words';
import { joinedStore, tellUnitsJoined } from './units-joined-taps';

const ANSWERS: Readonly<Record<UnitsJoined, { label: string; hint: string }>> = {
  one_bar: { label: LINES.oneBar.text, hint: LINES.oneBarHint.text },
  each_side: { label: LINES.eachSide.text, hint: LINES.eachSideHint.text },
};

/**
 * Asked once for a lift, in place of its load: a number would mean twice as much on one bar as on
 * two handles (VW-1298). The gear the lifter has only decides which answer stands first.
 */
export function UnitsJoinedQuestion({
  ask,
  size,
  unlock,
}: {
  ask: UnitsQuestion;
  size: Size;
  unlock: ReactElement;
}): ReactElement {
  const isShut = useStore(lockStore, isLocked);
  const { sending, error } = useStore(joinedStore);
  return (
    <View testID="units-joined" style={{ gap: 12 }}>
      <Line size={size.title + 2} weight="700">
        {LINES.joinedAsk.text}
      </Line>
      {isShut ? (
        unlock
      ) : (
        <Row>
          {ask.options.map((joined) => (
            <BigButton
              key={joined}
              {...ANSWERS[joined]}
              accessibilityLabel={`${ANSWERS[joined].label}, ${ANSWERS[joined].hint}`}
              height={size.height}
              fontSize={size.fontSize - 2}
              isDisabled={sending !== null}
              onPress={() => void tellUnitsJoined(ask.exerciseId, joined)}
            />
          ))}
        </Row>
      )}
      <Line size={size.body} isDim>
        {LINES.joinedLater.text}
      </Line>
      {error !== null && (
        <Marked tone="warning" testID="units-joined-message">
          <Line size={size.body}>{whyNotSaved(error)}</Line>
        </Marked>
      )}
    </View>
  );
}

const whyNotSaved = (error: string): string =>
  error === 'not_saved' ? LINES.joinedNotSaved.text : refusalWords(error).detail;
