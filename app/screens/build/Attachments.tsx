// What the lifter has besides units and free weights. Each one is a yes, a no or not answered yet,
// and a no takes lifts out of the block, so one that is only left alone never becomes a no.

import { Chip } from '@titan-design/react-ui';
import { View } from 'react-native';
import type { Attachment, AttachmentAnswers } from '../../../src/coaching/types';
import { attachmentLabel } from '../../../src/ui/planner/attachment-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Words } from '../../../src/ui/planner/parts/Words';
import { PickRow, type Sheets } from './PickRow';
import { attachmentsInShort, openAttachments } from './words';

interface AttachmentsRowProps {
  /** What to ask about. Answers about anything else stay as they are. */
  asked: readonly Attachment[];
  answers: AttachmentAnswers;
  onAnswer: (answers: AttachmentAnswers) => void;
  sheets: Sheets;
}
export function AttachmentsRow({ asked, answers, onAnswer, sheets }: AttachmentsRowProps) {
  if (asked.length === 0) return null;
  const open = openAttachments(asked, answers);
  const give = (which: readonly Attachment[], answer: boolean | undefined): void =>
    onAnswer(withAnswer(answers, which, answer));
  return (
    <PickRow
      name="attachments"
      title="What else do you have?"
      {...attachmentsInShort(asked, answers)}
      sheets={sheets}
    >
      <View>
        {asked.map((one) => (
          <YesNo
            key={one}
            name={attachmentLabel(one)}
            answer={answers[one]}
            onAnswer={(answer) => give([one], answer)}
          />
        ))}
      </View>
      {open.length > 0 && (
        <Act onPress={() => give(open, false)}>
          {open.length === asked.length ? 'None of these' : 'No to the rest'}
        </Act>
      )}
    </PickRow>
  );
}

interface YesNoProps {
  name: string;
  /** `undefined`: not answered, and then neither is lit. */
  answer: boolean | undefined;
  onAnswer: (answer: boolean | undefined) => void;
}
/** A tap on what is lit takes the answer back. */
function YesNo({ name, answer, onAnswer }: YesNoProps) {
  const said = answer === undefined ? 'not answered' : answer ? 'yes' : 'no';
  return (
    <View
      role="group"
      accessibilityLabel={`${name}, ${said}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Words size={17}>{name}</Words>
      </View>
      {[true, false].map((one) => {
        const isOn = answer === one;
        return (
          <Chip
            key={String(one)}
            size="lg"
            variant={isOn ? 'solid' : 'outline'}
            tone={isOn && one ? 'brand' : 'neutral'}
            isSelected={isOn}
            onPress={() => onAnswer(isOn ? undefined : one)}
            accessibilityLabel={one ? name : `No ${inText(name)}`}
            style={{ width: 64, minHeight: 44, justifyContent: 'center' }}
          >
            {one ? 'Yes' : 'No'}
          </Chip>
        );
      })}
    </View>
  );
}

const inText = (name: string): string => (name === 'V-bar' ? name : name.toLowerCase());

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
