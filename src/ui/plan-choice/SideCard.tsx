import { type ReactElement, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { getSemanticColors, Surface } from '@titan-design/react-ui';

import { Words } from '../planner/parts/Words';

const t = getSemanticColors('dark');

interface SideCardProps {
  title: string;
  sub: string;
  isPicked: boolean;
  onPick: () => void;
  children?: ReactNode;
}

/** One of the sides to choose from. None is picked until the lifter does. */
export function SideCard({ title, sub, isPicked, onPick, children }: SideCardProps): ReactElement {
  return (
    <Pressable
      onPress={onPick}
      accessibilityRole="radio"
      accessibilityLabel={`${title}, ${sub}`}
      accessibilityState={{ checked: isPicked }}
      style={{ flex: 1, minWidth: 0 }}
    >
      <Surface
        raise={1}
        style={{
          ...{ flex: 1, padding: 14, gap: 8, borderRadius: 12, borderWidth: 2, minHeight: 76 },
          borderColor: isPicked ? t['brand-primary'] : t['hairline-default'],
        }}
      >
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Words isTitle size={18}>
              {title}
            </Words>
            <Words isDim size={15}>
              {sub}
            </Words>
          </View>
          <Mark isOn={isPicked} />
        </View>
        {children}
      </Surface>
    </Pressable>
  );
}

function Mark({ isOn }: { isOn: boolean }): ReactElement {
  return (
    <View
      style={{
        ...{ width: 24, height: 24, borderRadius: 12, borderWidth: 2 },
        ...{ alignItems: 'center', justifyContent: 'center' },
        borderColor: isOn ? t['brand-primary'] : t['text-tertiary'],
      }}
    >
      {isOn && (
        <View
          style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: t['brand-primary'] }}
        />
      )}
    </View>
  );
}

/** Side by side, also on an iPhone: a choice reads best next to the other one. */
export const Sides = ({ label, children }: { label: string; children: ReactNode }) => (
  <View
    accessibilityRole="radiogroup"
    accessibilityLabel={label}
    style={{ flexDirection: 'row', alignItems: 'stretch', gap: 10 }}
  >
    {children}
  </View>
);
