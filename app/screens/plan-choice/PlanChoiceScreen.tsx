import { Children, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { PlanQuestion } from '../../../src/ui/plan-choice/types';
import {
  usePlanAnswer,
  usePlanQuestions,
  type PlanSendState,
} from '../../../src/ui/plan-choice/use-plan-choice';
import { headlineFor } from '../../../src/ui/plan-choice/words';
import { useNavigation } from '../../src/frame/navigation';
import { Screen } from '../../src/frame/Screen';
import { DatesSides } from './DatesSides';
import { VersionsSides } from './VersionsSides';

const TITLE = 'Your plan';

/** The questions sync could not settle, one at a time. Leaving the page leaves them open. */
export function PlanChoiceScreen() {
  const look = usePlanQuestions();
  const answer = usePlanAnswer();
  if (look.kind === 'loading') return <Screen title={TITLE} />;
  if (look.kind === 'failed') {
    return (
      <Screen title={TITLE}>
        <Words size={17}>Your plans could not be read.</Words>
        <Act onPress={look.retry}>Try again</Act>
      </Screen>
    );
  }
  const waiting = look.questions.filter(isOpen);
  const question = waiting[0] ?? look.questions[0];
  if (question === undefined) return <AllSettled />;
  // Keyed, so that a pick never carries over to another question.
  return <Question key={keyOf(question)} {...{ question, answer }} after={waiting.length - 1} />;
}

const isOpen = (question: PlanQuestion): boolean =>
  question.kind === 'dates' || question.chosen === null;

/** A new version of the same plan is a new question. */
const keyOf = (question: PlanQuestion): string =>
  question.kind === 'versions'
    ? [question.id, ...question.versions.map(({ versionId }) => versionId)].join()
    : question.id;

function AllSettled() {
  const { go } = useNavigation();
  return (
    <Screen title={TITLE}>
      <Words size={17}>Nothing to choose.</Words>
      <Act onPress={() => go({ screen: 'program', at: 'year' })}>See your program</Act>
    </Screen>
  );
}

interface QuestionProps {
  question: PlanQuestion;
  answer: ReturnType<typeof usePlanAnswer>;
  /** Questions still open after this one. */
  after: number;
}

function Question({ question, answer, after }: QuestionProps) {
  const chosen = question.kind === 'versions' ? question.chosen : null;
  const [picked, setPicked] = useState<string | null>(chosen);
  const canSend = picked !== null && picked !== chosen && answer.state !== 'sending';
  const { id } = question;
  const sub = [
    ...(question.kind === 'versions' ? [question.program] : []),
    ...(after > 0 ? [`${after} more after this`] : []),
  ].join(' · ');
  const use = (keepOthers: boolean): void => {
    if (picked === null) return;
    if (question.kind === 'versions') {
      return answer.send({ kind: 'version', id, versionId: picked, keepOthers });
    }
    answer.send({ kind: 'program', id, use: picked === 'here' ? 'here' : 'waiting' });
  };
  return (
    <Screen
      title={headlineFor(question)}
      {...(sub !== '' && { sub })}
      footer={
        <Footer state={answer.state}>
          {question.kind === 'versions' && (
            <Act isWide isDisabled={!canSend} onPress={() => use(true)}>
              {question.versions.length === 2 ? 'Keep both' : 'Keep all'}
            </Act>
          )}
          <Act tone="main" isWide isDisabled={!canSend} onPress={() => use(false)}>
            Use this one
          </Act>
        </Footer>
      }
    >
      {chosen !== null && (
        <Panel tone="success">
          <Words>Saved. Your plan changes at the next sync.</Words>
        </Panel>
      )}
      {question.kind === 'versions' ? (
        <VersionsSides {...{ question, picked }} onPick={setPicked} />
      ) : (
        <DatesSides {...{ question, picked }} onPick={setPicked} />
      )}
    </Screen>
  );
}

const PROBLEMS: Partial<Record<PlanSendState, string>> = {
  changed: 'The plans changed in the meantime. Nothing was saved. Look once more.',
  failed: 'That was not saved. Try again.',
};

function Footer({ state, children }: { state: PlanSendState; children: ReactNode }) {
  const problem = PROBLEMS[state];
  return (
    <View style={{ gap: 8 }}>
      {problem !== undefined && (
        <View accessible accessibilityRole="alert">
          <Words isBold>{problem}</Words>
        </View>
      )}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {Children.toArray(children).map((button, i) => (
          <View key={i} style={{ flex: 1, minWidth: 0 }}>
            {button}
          </View>
        ))}
      </View>
    </View>
  );
}
