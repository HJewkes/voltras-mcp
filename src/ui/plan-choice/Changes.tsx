import { type ReactElement } from 'react';
import { View } from 'react-native';
import { getSemanticColors } from '@titan-design/react-ui';

import { Panel } from '../planner/parts/Panel';
import { Words } from '../planner/parts/Words';
import type { ChangeGroup, ChangeLine } from './types';

const t = getSemanticColors('dark');

interface ChangesProps {
  groups: readonly ChangeGroup[];
  /** Over the two columns, when the cards above do not stand right over them. */
  heads?: readonly [string, string];
}

/** Where two versions differ, each side under its own card. */
export function Changes({ groups, heads }: ChangesProps): ReactElement {
  if (groups.length === 0) {
    return (
      <Panel {...(heads && { title: heads.join(' and ') })}>
        <Words>Both say the same. Either one is fine.</Words>
      </Panel>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      {heads && <Pair sides={heads} isHead />}
      {groups.map(({ where, lines }) => (
        <Panel key={where ?? ''} title={where ?? 'Whole plan'} gap={0}>
          {lines.map((line, i) => (
            <Line key={`${line.what}-${i}`} line={line} isLast={i === lines.length - 1} />
          ))}
        </Panel>
      ))}
    </View>
  );
}

function Line({ line, isLast }: { line: ChangeLine; isLast: boolean }): ReactElement {
  return (
    <View
      style={{
        ...{ paddingVertical: 10, gap: 4, borderColor: t['hairline-default'] },
        borderBottomWidth: isLast ? 0 : 1,
      }}
    >
      <Words isDim size={15}>
        {line.what}
      </Words>
      {line.sides === null ? <Words>Another setting differs</Words> : <Pair sides={line.sides} />}
    </View>
  );
}

function Pair(props: { sides: readonly [string, string]; isHead?: boolean }): ReactElement {
  const { sides, isHead = false } = props;
  return (
    <View style={{ flexDirection: 'row', gap: 16 }}>
      {sides.map((side, i) => (
        <View key={i} style={{ flex: 1, minWidth: 0 }}>
          <Words isTitle={isHead} isBold={!isHead} size={17}>
            {side}
          </Words>
        </View>
      ))}
    </View>
  );
}
