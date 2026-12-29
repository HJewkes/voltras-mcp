import { View } from 'react-native';
import { useStore } from 'zustand';
import { Button, ButtonText, Surface } from '@titan-design/react-ui';

import type { ListedDevice } from '../../remote/pairing-routes.js';
import { allowsRelease } from '../adapter';
import { dashboardStore } from '../store';
import { deviceDetail } from './devices-model';
import { DevicesText, HAIRLINE } from './DevicesText';

const DIVIDED_ROW = {
  paddingVertical: 14,
  borderTopWidth: 1,
  borderTopColor: HAIRLINE,
} as const;

export function PairedList(props: {
  devices: ListedDevice[];
  now: number;
  onRevoke: (id: string) => void;
}): React.JSX.Element {
  const canRelease = useStore(dashboardStore, (s) => allowsRelease(s.snapshot));
  return (
    <Surface
      raise={1}
      style={{ flexGrow: 2, flexShrink: 1, flexBasis: 340, padding: 28, gap: 14, minWidth: 0 }}
    >
      <DevicesText size={24} heading>
        Paired
      </DevicesText>
      <DevicesText dim>
        They can see the workout, change the rest, and save effort, bodyweight and check-ins.{' '}
        {canRelease
          ? 'They can also release the load during a set. They cannot load a unit.'
          : 'They cannot load or release a unit.'}
      </DevicesText>
      {props.devices.map((device) => (
        <DeviceRow key={device.id} device={device} now={props.now} onRevoke={props.onRevoke} />
      ))}
      {props.devices.length === 0 && (
        <View style={DIVIDED_ROW}>
          <DevicesText>No phone or iPad is paired</DevicesText>
        </View>
      )}
    </Surface>
  );
}

function DeviceRow(props: {
  device: ListedDevice;
  now: number;
  onRevoke: (id: string) => void;
}): React.JSX.Element {
  const { device } = props;
  return (
    <View
      testID="paired-device"
      style={{ ...DIVIDED_ROW, flexDirection: 'row', alignItems: 'center', gap: 16 }}
    >
      <View style={{ flex: 1 }}>
        <DevicesText size={18}>{device.label}</DevicesText>
        <DevicesText size={15} dim>
          {deviceDetail(device, props.now)}
        </DevicesText>
      </View>
      <Button
        variant="outline"
        color="secondary"
        size="md"
        accessibilityLabel={`Revoke ${device.label}`}
        onPress={() => props.onRevoke(device.id)}
      >
        <ButtonText className="font-body">Revoke</ButtonText>
      </Button>
    </View>
  );
}
