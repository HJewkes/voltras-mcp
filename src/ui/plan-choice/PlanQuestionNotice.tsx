import { type ReactElement } from 'react';
import { Pressable, View } from 'react-native';
import { ChevronRightIcon, getSemanticColors, Surface } from '@titan-design/react-ui';

import { Words } from '../planner/parts/Words';
import { usePlanQuestions } from './use-plan-choice';
import { noticeFor } from './words';

const t = getSemanticColors('dark');

/** One line while a question about the plan is open. Nothing otherwise. */
export function PlanQuestionNotice({ onOpen }: { onOpen: () => void }): ReactElement | null {
  const look = usePlanQuestions();
  const notice = look.kind === 'read' ? noticeFor(look.questions) : null;
  if (notice === null) return null;
  return (
    <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={notice}>
      <Surface level="base" style={{ borderLeftWidth: 5, borderLeftColor: t['status-warning'] }}>
        <View
          style={{
            ...{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 },
            ...{ paddingLeft: 11, paddingRight: 16, paddingVertical: 8 },
            ...{ borderBottomWidth: 1, borderColor: t['hairline-default'] },
          }}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            <Words isBold>{notice}</Words>
          </View>
          <ChevronRightIcon size={18} color={t['text-tertiary']} />
        </View>
      </Surface>
    </Pressable>
  );
}
