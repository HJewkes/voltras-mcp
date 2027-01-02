import { View } from 'react-native';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { usePlannerSend } from '../../../src/ui/planner/use-planner';

export type Send = ReturnType<typeof usePlannerSend>;

/** An answer that did not go through stays here until another one does. */
export function AnswerNote({ answer: { state, retry } }: { answer: Send }) {
  if (state.kind === 'idle' || state.kind === 'sending') return null;
  const text =
    state.kind === 'refused' ? `Not saved. ${state.why.text}` : 'This may not have been saved.';
  return (
    <View accessibilityRole="alert" style={{ gap: 8, alignItems: 'flex-start' }}>
      <Words size={16}>{text}</Words>
      <Act onPress={() => void retry()}>Try again</Act>
    </View>
  );
}
