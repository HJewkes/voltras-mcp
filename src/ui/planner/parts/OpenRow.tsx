import { type ReactElement } from 'react';
import { View } from 'react-native';
import {
  ChevronRightIcon,
  getSemanticColors,
  ListItem,
  ListItemTrailing,
} from '@titan-design/react-ui';

import { Tag } from './Tag';
import { Words } from './Words';

const t = getSemanticColors('dark');

interface OpenRowProps {
  title: string;
  /** What is picked, in a few words. `null`: nothing is said yet. */
  summary: string | null;
  /** What is still to be answered, so it never looks like an answer. */
  open?: string | null;
  /** The title looks like a card's own. */
  isTitle?: boolean;
  onPress: () => void;
}

/** titan's ListItem: what is picked in short, and a sheet with all there is behind it. */
export function OpenRow(props: OpenRowProps): ReactElement {
  const { title, summary, open = null, isTitle = false, onPress } = props;
  const spoken = [title, summary, open].filter((part) => part !== null).join(', ');
  return (
    <ListItem
      onPress={onPress}
      accessibilityLabel={spoken}
      style={{
        ...{ flexDirection: 'row', alignItems: 'center', minHeight: 48 },
        ...{ paddingHorizontal: 0, paddingVertical: 0 },
      }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Words size={isTitle ? 17 : 16} isTitle={isTitle} isBold>
          {title}
        </Words>
        {summary !== null && <Words isDim>{summary}</Words>}
        {open !== null && (
          <View style={{ flexDirection: 'row' }}>
            <Tag tone="warning">{open}</Tag>
          </View>
        )}
      </View>
      <ListItemTrailing>
        <ChevronRightIcon size={18} color={t['text-tertiary']} />
      </ListItemTrailing>
    </ListItem>
  );
}
