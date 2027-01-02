import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { Button, ButtonText, Surface, getSemanticColors } from '@titan-design/react-ui';

import type { DevicesReply } from '../../remote/pairing-routes.js';
import { countdown, formatCode, OFF_REASONS, typedAddress } from './devices-model';
import { DevicesText, HAIRLINE, HEADING_FONT, Step } from './DevicesText';
import { KindToggle } from './KindToggle';
import { QrCode } from './QrCode';
import type { DevicesPageState } from './use-devices';

const t = getSemanticColors('dark');
const QR_SIZE = 248;

function Card({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <Surface
      raise={1}
      style={{ flexGrow: 3, flexShrink: 1, flexBasis: 560, padding: 28, gap: 28, minWidth: 0 }}
    >
      {children}
    </Surface>
  );
}

export function RemoteAccessOff(props: {
  reason: NonNullable<DevicesReply['remoteAccess']>['reason'];
}): React.JSX.Element {
  const { why, fix } = OFF_REASONS[props.reason ?? 'bind_failed'];
  return (
    <Card>
      <View testID="remote-off" style={{ gap: 12 }}>
        <DevicesText size={24} heading>
          Remote access is off
        </DevicesText>
        <DevicesText size={20}>{why}</DevicesText>
        <DevicesText size={20}>{fix}</DevicesText>
        <DevicesText dim>
          No phone or iPad can connect until then. The setup steps are in docs/remote-access.md.
        </DevicesText>
      </View>
    </Card>
  );
}

export function AddDevice(props: { page: DevicesPageState; address: string }): React.JSX.Element {
  const { page, address } = props;
  const device = page.kind === 'ipad' ? 'iPad' : 'phone';
  return (
    <Card>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 24 }}>
        <View style={{ flexGrow: 1 }}>
          <DevicesText size={24} heading>
            Add a phone or iPad
          </DevicesText>
        </View>
        <KindToggle kind={page.kind} onChange={page.chooseKind} />
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 28 }}>
        <QrCode text={address} size={QR_SIZE} />
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 240, gap: 22 }}>
          <Step n={1} title={`Turn on Tailscale on the ${device}`} />
          <Step n={2} title="Point its camera at this QR code">
            <DevicesText dim>Or open {typedAddress(address)} in Safari</DevicesText>
          </Step>
          <Step n={3} title="Add the page to the Home Screen">
            <DevicesText dim>The {device} shows how</DevicesText>
          </Step>
        </View>
      </View>
      <View style={{ borderTopWidth: 1, borderTopColor: HAIRLINE, paddingTop: 24 }}>
        <Step n={4} title="Open it from the Home Screen and type this code">
          <Code page={page} />
        </Step>
      </View>
    </Card>
  );
}

function Code({ page }: { page: DevicesPageState }): React.JSX.Element {
  const { code, now, error } = page;
  if (code?.state === 'live') {
    return (
      <>
        <Text
          testID="pairing-code"
          style={{
            color: t['text-primary'],
            fontSize: 64,
            fontWeight: '700',
            letterSpacing: 5,
            fontFamily: HEADING_FONT,
          }}
        >
          {formatCode(code.code)}
        </Text>
        <DevicesText dim>Works once. New code in {countdown(code.expiresAt, now)}</DevicesText>
      </>
    );
  }
  if (code?.state !== 'spent' && error === null)
    return <DevicesText dim>Making a code</DevicesText>;
  return (
    <View style={{ alignItems: 'flex-start', gap: 12 }}>
      {code?.state === 'spent' && (
        <DevicesText dim>That code has been used or no longer works.</DevicesText>
      )}
      <Button variant="outline" color="secondary" size="md" onPress={page.newCode}>
        <ButtonText className="font-body">New code</ButtonText>
      </Button>
    </View>
  );
}
