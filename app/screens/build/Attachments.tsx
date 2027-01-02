// What the lifter has besides units and free weights. Each one is a yes, a no or not answered yet,
// and a no takes lifts out of the block, so a chip that is only left alone never becomes one.

import { Chip } from '@titan-design/react-ui';
import { View } from 'react-native';
import type { Attachment, AttachmentAnswers } from '../../../src/coaching/types';
import { attachmentLabel } from '../../../src/ui/planner/attachment-words';
import { Panel } from '../../../src/ui/planner/parts/Panel';

interface AttachmentsQuestionProps {
  /** What to ask about. Answers about anything else stay as they are. */
  asked: readonly Attachment[];
  answers: AttachmentAnswers;
  onAnswer: (answers: AttachmentAnswers) => void;
}

/** A chip says yes, or takes its yes back. Only "No others" says no, for all that is left. */
export function AttachmentsQuestion({ asked, answers, onAnswer }: AttachmentsQuestionProps) {
  if (asked.length === 0) return null;
  const open = asked.filter((one) => answers[one] === undefined);
  const refused = asked.filter((one) => answers[one] === false);
  const isAllSaid = open.length === 0;
  const give = (which: readonly Attachment[], answer: boolean | undefined): void =>
    onAnswer(withAnswer(answers, which, answer));
  return (
    <Panel title="What else do you have?">
      <View
        role="group"
        accessibilityLabel="Attachments"
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
      >
        {asked.map((one) => (
          <AttachmentChip
            key={one}
            name={attachmentLabel(one)}
            answer={answers[one]}
            onPress={() => give([one], answers[one] === true ? undefined : true)}
          />
        ))}
        {(open.length > 0 || refused.length > 0) && (
          <Chip
            size="lg"
            variant={isAllSaid ? 'solid' : 'outline'}
            tone={isAllSaid ? 'brand' : 'neutral'}
            isSelected={isAllSaid}
            onPress={() => (isAllSaid ? give(refused, undefined) : give(open, false))}
            style={{ minHeight: 44 }}
          >
            {asked.some((one) => answers[one] === true) ? 'No others' : 'None of these'}
          </Chip>
        )}
      </View>
    </Panel>
  );
}

interface AttachmentChipProps {
  name: string;
  /** `undefined`: not answered. */
  answer: boolean | undefined;
  onPress: () => void;
}
/** Lit for a yes, "No bench" on a filled grey chip for a no, and a bare outline until answered. */
function AttachmentChip({ name, answer, onPress }: AttachmentChipProps) {
  const no = `No ${name === 'V-bar' ? name : name.toLowerCase()}`;
  return (
    <Chip
      size="lg"
      variant={answer === true ? 'solid' : answer === false ? 'subtle' : 'outline'}
      tone={answer === true ? 'brand' : 'neutral'}
      isSelected={answer === true}
      onPress={onPress}
      accessibilityLabel={answer === undefined ? `${name}, not answered` : undefined}
      style={{ minHeight: 44 }}
    >
      {answer === false ? no : name}
    </Chip>
  );
}

/** `undefined` drops the answer, so it is not answered again rather than a no. */
function withAnswer(
  answers: AttachmentAnswers,
  which: readonly Attachment[],
  answer: boolean | undefined,
): AttachmentAnswers {
  const kept = Object.entries(answers).filter(([one]) => !which.includes(one as Attachment));
  const given = answer === undefined ? [] : which.map((one) => [one, answer]);
  return Object.fromEntries([...kept, ...given]);
}
