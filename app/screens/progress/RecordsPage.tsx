import type { ReactElement } from 'react';
import { loadText, setText } from '../../../src/ui/planner/load-words';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { LiftRecord } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { Between } from './layout';
import { Look } from './Look';
import { longDate } from './words';

/** Every lift with its best set, the newest record first. A lift with no load goes last. */
export function RecordsPage({ picked }: { picked?: string }): ReactElement {
  const { go } = useNavigation();
  return (
    <Look query={{ page: 'records' }} none="No lifts done yet.">
      {(records) => (
        <Panel title="Best set of each lift" gap={0}>
          {records.length === 0 && <Words size={17}>No lifts done yet.</Words>}
          {newestFirst(records).map((record, i) => {
            const { exerciseId, name } = record.lift;
            return (
              <Row
                key={exerciseId}
                label={name}
                isPicked={exerciseId === picked}
                isLast={i === records.length - 1}
                onPress={() => go({ screen: 'progress', at: 'lift', exerciseId })}
              >
                <RecordWords record={record} />
              </Row>
            );
          })}
        </Panel>
      )}
    </Look>
  );
}

function newestFirst(records: readonly LiftRecord[]): LiftRecord[] {
  const dayOf = ({ bestSingle }: LiftRecord): string => bestSingle?.on ?? '';
  return [...records].sort((a, b) => dayOf(b).localeCompare(dayOf(a)));
}

function RecordWords({ record }: { record: LiftRecord }): ReactElement {
  const { lift, bestSingle, isNew } = record;
  return (
    <>
      <Between>
        <Words isTitle size={17}>
          {lift.name}
        </Words>
        {isNew && <Tag tone="success">new</Tag>}
      </Between>
      {bestSingle === null ? (
        <Words isDim>No load recorded in a hard week</Words>
      ) : (
        <Between>
          <Words>{setText(bestSingle.from)}</Words>
          <Words isDim size={15}>
            {longDate(bestSingle.on)}
          </Words>
        </Between>
      )}
    </>
  );
}

/** An estimate, always worded as one. */
export const estimateText = (estimate: NonNullable<LiftRecord['bestSingle']>['estimate']): string =>
  loadText({ kind: 'projected', ...estimate });
