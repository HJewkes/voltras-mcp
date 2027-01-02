/**
 * The optional session check-in on the summary page (VW-1131). Closed until the lifter opens it,
 * so the summary reads the same without it. Saves through `session.checkin`, the action the
 * coach uses, and shows what is stored with a way to correct it.
 */
import React, { useRef, useState } from 'react';
import { View } from 'react-native';
import { Alert, AlertTitle, Button, FormField, Input, Typography } from '@titan-design/react-ui';

import { screenSource } from '../../dashboard/spa/source-in-use';
import { send, type FlowContext, type Post } from '../../dashboard/spa/checkin/CheckinPage';
import {
  CARD_MAX_WIDTH,
  Footer,
  ScaleQuestion,
  StepErrorAlert,
  TOUCH_TARGET_PX,
} from '../../dashboard/spa/checkin/CheckinSteps';
import { createAttemptIds, type StepError } from '../../dashboard/spa/checkin/checkin-model';
import { useIsNarrowViewport } from '../../dashboard/spa/use-viewport';
import { SPACE } from '../../dashboard/spa/planner/design';
import { createMutationLatch } from '../../dashboard/spa/planner/mutation-latch';
import { ButtonLabel, PanelCard } from '../../dashboard/spa/planner/PanelCard';
import {
  ANSWER_MAX_CHARS,
  afterSave,
  askedQuestions,
  notStored,
  planSave,
  savedLines,
  type Answers,
  type CheckinQuestion,
  type CheckinWriteResult,
} from './session-checkin-model';
import type { SessionCheckinView } from '../../dashboard/read-models/session-summary-view';

type SaveContext = Pick<FlowContext, 'post' | 'ids' | 'flowId'>;

function createSaveContext(post: Post, sessionId: string): SaveContext {
  const mint = (): string => `${sessionId}-${Math.random().toString(36).slice(2)}`;
  return { post, ids: createAttemptIds(mint), flowId: `session-checkin-${sessionId}` };
}

interface CardProps {
  sessionId: string;
  checkin: SessionCheckinView;
  /** Called with what is stored after a save; the caller owns it, so a reload stays in step. */
  onSaved: (checkin: SessionCheckinView) => void;
}

function useSessionCheckin({ sessionId, checkin, onSaved }: CardProps) {
  const [draft, setDraft] = useState<Answers | null>(null);
  const [error, setError] = useState<StepError | null>(null);
  const [missed, setMissed] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const ctx = useRef<SaveContext | null>(null);
  ctx.current ??= createSaveContext(screenSource().act, sessionId);
  const latch = useRef<ReturnType<typeof createMutationLatch> | null>(null);
  latch.current ??= createMutationLatch({ onBusyChange: setBusy });

  const show = (next: Answers | null): void => {
    setDraft(next);
    setError(null);
  };
  const open = (): void => {
    const codes = askedQuestions(checkin).map(({ code }) => code);
    show(Object.fromEntries(codes.map((code) => [code, checkin.answers[code] ?? ''])));
    setMissed([]);
  };
  const answer = (code: string, value: string): void => show({ ...draft, [code]: value });

  const save = async (): Promise<void> => {
    const plan = planSave(checkin.answers, draft ?? {});
    if (plan.kind === 'unchanged') return show(null);
    if (plan.kind === 'invalid') return setError({ kind: 'invalid_input', message: plan.message });
    await latch.current?.run(async () => {
      const input = { sessionId, answers: plan.answers };
      const out = await send<CheckinWriteResult>(
        ctx.current as SaveContext,
        'session_checkin',
        'session.checkin',
        input,
      );
      if (!out.ok) return setError(out.error);
      const after = afterSave(checkin, plan.answers, out.value);
      onSaved(after);
      setMissed(notStored(after, plan.answers));
      show(null);
    });
  };
  return { draft, error, missed, busy, open, answer, save, close: () => show(null) };
}

export function SessionCheckinCard(props: CardProps): React.JSX.Element {
  const flow = useSessionCheckin(props);
  const narrow = useIsNarrowViewport();
  const editing = flow.draft !== null;
  const lines = savedLines(props.checkin);
  return (
    <View testID="session-checkin" style={{ width: '100%' }}>
      <PanelCard title={lines.length > 0 ? 'Check-in saved' : 'Check-in (optional)'}>
        <View style={{ gap: SPACE.md, maxWidth: CARD_MAX_WIDTH }}>
          {flow.missed.length > 0 && (
            <Alert status="warning" accessibilityRole="alert">
              <AlertTitle>{`Not saved: ${flow.missed.join(', ')}`}</AlertTitle>
            </Alert>
          )}
          {flow.draft !== null ? (
            <CheckinForm {...flow} draft={flow.draft} questions={askedQuestions(props.checkin)} />
          ) : (
            lines.map((line) => <SavedLine key={line.label} {...line} />)
          )}
          {!editing && (
            <View style={{ alignSelf: narrow ? 'stretch' : 'flex-start' }}>
              <CardButton
                label={lines.length > 0 ? 'Change' : 'Add check-in'}
                quiet
                onPress={flow.open}
              />
            </View>
          )}
        </View>
      </PanelCard>
    </View>
  );
}

function SavedLine(props: { label: string; value: string }): React.JSX.Element {
  return (
    <View>
      <Typography variant="caption" color="secondary">
        {props.label}
      </Typography>
      <Typography variant="body1">{props.value}</Typography>
    </View>
  );
}

function CheckinForm(props: {
  questions: readonly CheckinQuestion[];
  draft: Answers;
  busy: boolean;
  error: StepError | null;
  answer: (code: string, value: string) => void;
  save: () => Promise<void>;
  close: () => void;
}): React.JSX.Element {
  const narrow = useIsNarrowViewport();
  return (
    <>
      {props.questions.map((question) => (
        <QuestionField
          key={question.code}
          question={question}
          value={props.draft[question.code] ?? ''}
          onChange={(value) => props.answer(question.code, value)}
        />
      ))}
      <StepErrorAlert error={props.error} onRetry={() => void props.save()} />
      <Footer narrow={narrow}>
        <CardButton label="Cancel" quiet isDisabled={props.busy} onPress={props.close} />
        <CardButton label="Save" isDisabled={props.busy} onPress={() => void props.save()} />
      </Footer>
    </>
  );
}

function QuestionField(props: {
  question: CheckinQuestion;
  value: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  const { label, kind } = props.question;
  if (kind === 'scale') {
    return (
      <ScaleQuestion
        label={label}
        orientation="horizontal"
        value={props.value === '' ? null : props.value}
        onChange={props.onChange}
      />
    );
  }
  return (
    <FormField label={label}>
      <Input
        aria-label={label}
        multiline
        numberOfLines={2}
        maxLength={ANSWER_MAX_CHARS}
        value={props.value}
        onChangeText={props.onChange}
      />
    </FormField>
  );
}

function CardButton(props: {
  label: string;
  quiet?: boolean;
  isDisabled?: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Button
      variant={props.quiet === true ? 'outline' : 'solid'}
      isDisabled={props.isDisabled}
      onPress={props.onPress}
      style={{ minHeight: TOUCH_TARGET_PX }}
    >
      <ButtonLabel tone={props.quiet === true ? 'on-surface' : 'on-solid'}>
        {props.label}
      </ButtonLabel>
    </Button>
  );
}
