// Changing one lift of the draft. Edits go to week 1, and the later weeks follow.

import { View } from 'react-native';
import { loadText, unitText } from '../../../src/ui/planner/load-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Sheet } from '../../../src/ui/planner/parts/Sheet';
import { Stepper } from '../../../src/ui/planner/parts/Stepper';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { DraftLiftView, ReadAs, ReadLbs, SwapOption } from '../../../src/ui/planner/types';
import { Needs, NotSaved } from './Notices';
import type { Answering } from './use-answer';
import { FIND_IT, laterWords, numberIn, type LiftInWeek } from './words';

interface LiftSheetProps {
  through: readonly LiftInWeek[];
  answering: Answering;
  onClose: () => void;
}
export function LiftSheet({ through, answering, onClose }: LiftSheetProps) {
  const lift = through[0]?.lift;
  if (lift === undefined) return null;
  const { rowId, swaps } = lift;
  const { give } = answering;
  /** Just above what was tapped, so it is in sight wherever the sheet is scrolled. */
  const failedAt = (...kinds: string[]) =>
    answering.last?.kind === 'edit_draft' &&
    kinds.includes(answering.last.edit.kind) && <NotSaved answering={answering} />;
  const later = laterWords(through);
  return (
    <Sheet title={lift.lift.name} isOpen onClose={onClose}>
      <Why lift={lift} />
      {later !== null && <Words isDim>{later}</Words>}
      {failedAt('load', 'sets')}
      <Numbers lift={lift} give={give} />
      {failedAt('swap')}
      <Swaps
        swaps={swaps}
        onPick={(to) => give({ kind: 'edit_draft', rowId, edit: { kind: 'swap', to } })}
      />
      {failedAt('remove')}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <Act tone="main" onPress={onClose}>
          Done
        </Act>
        <Act onPress={() => give({ kind: 'edit_draft', rowId, edit: { kind: 'remove' } }, onClose)}>
          Take it out
        </Act>
      </View>
    </Sheet>
  );
}

function Why({ lift }: { lift: DraftLiftView }) {
  const { reason, load } = lift;
  const isFindSaid = load.kind !== 'find_it' || reason?.code === 'load_find_it';
  return (
    <>
      {reason !== null && <Words size={17}>{reason.text}</Words>}
      {!isFindSaid && <Words size={17}>{FIND_IT}</Words>}
      <Needs lift={lift} />
    </>
  );
}

function Numbers({ lift, give }: { lift: DraftLiftView; give: Answering['give'] }) {
  const { rowId, sets, stepLbs } = lift;
  const load = numberIn(lift.load);
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 20 }}>
      {load !== null && (
        <Stepper
          label="Load in week 1"
          value={load.lbs}
          unit={unitText(load)}
          step={stepLbs}
          min={stepLbs}
          onChange={(lbs) =>
            give({
              kind: 'edit_draft',
              rowId,
              edit: { kind: 'load', load: { ...readingOf(load), lbs } },
            })
          }
        />
      )}
      <Stepper
        label="Sets a day"
        value={sets}
        step={1}
        min={1}
        onChange={(next) => give({ kind: 'edit_draft', rowId, edit: { kind: 'sets', sets: next } })}
      />
    </View>
  );
}

/** Only what the number counts: where the old load came from does not belong to a new one. */
function readingOf(load: ReadLbs): ReadAs {
  if (load.reads === 'each_unit') return { scale: 'each_unit', reads: load.reads };
  if (load.reads === 'bar_total') return { scale: 'bar_total', reads: load.reads };
  return { scale: 'free_weight', reads: load.reads };
}

interface SwapsProps {
  swaps: readonly SwapOption[];
  onPick: (exerciseId: string) => void;
}
function Swaps({ swaps, onPick }: SwapsProps) {
  if (swaps.length === 0) return null;
  return (
    <View>
      <Words isTitle size={17}>
        Swap it
      </Words>
      {swaps.map(({ lift, reason, load }, i) => (
        <Row
          key={lift.exerciseId}
          label={`Swap to ${lift.name}`}
          onPress={() => onPick(lift.exerciseId)}
          isLast={i === swaps.length - 1}
        >
          <Words size={17} isBold>
            {lift.name}
          </Words>
          <Words>{loadText(load)}</Words>
          <Words size={15} isDim>
            {reason.text}
          </Words>
        </Row>
      ))}
    </View>
  );
}
