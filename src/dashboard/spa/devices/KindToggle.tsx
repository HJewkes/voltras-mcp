import { Pressable, View } from 'react-native';
import { getSemanticColors } from '@titan-design/react-ui';

import type { DeviceKind } from '../../remote/paired-devices.js';
import { DevicesText } from './DevicesText';

const t = getSemanticColors('dark');
const KINDS: readonly { kind: DeviceKind; label: string }[] = [
  { kind: 'phone', label: 'Phone' },
  { kind: 'ipad', label: 'iPad' },
];

/** Chosen here because the server takes the kind from the Mac, never from the device. */
export function KindToggle(props: {
  kind: DeviceKind;
  onChange: (kind: DeviceKind) => void;
}): React.JSX.Element {
  return (
    <View style={{ flexDirection: 'row', gap: 4 }}>
      {KINDS.map(({ kind, label }) => (
        <Pressable
          key={kind}
          testID={`kind-${kind}`}
          onPress={() => props.onChange(kind)}
          accessibilityRole="button"
          aria-pressed={kind === props.kind}
          style={{
            minHeight: 44,
            justifyContent: 'center',
            paddingHorizontal: 18,
            borderRadius: 8,
            backgroundColor: kind === props.kind ? t['surface-overlay'] : 'transparent',
          }}
        >
          <DevicesText dim={kind !== props.kind}>{label}</DevicesText>
        </Pressable>
      ))}
    </View>
  );
}
