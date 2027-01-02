import type { ReactElement } from 'react';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Words } from '../../../src/ui/planner/parts/Words';
import { useNavigation } from '../../src/frame/navigation';

/** The only way to the page for sync. It stands last in Progress. */
export function SyncRow(): ReactElement {
  const { go } = useNavigation();
  return (
    <Row label="Sync" isLast onPress={() => go({ screen: 'sync' })}>
      <Words isDim>Sync</Words>
    </Row>
  );
}
