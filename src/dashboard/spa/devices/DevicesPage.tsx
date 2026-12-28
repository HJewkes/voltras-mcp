/**
 * `#/devices` (VW-854): pair a phone or iPad with a QR code and a typed code, list the paired
 * ones, revoke one. The QR code holds only the address. The code is only ever text on this page.
 *
 * It works on the Mac alone. The port a paired device reaches has none of these routes.
 */
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Spinner, Surface } from '@titan-design/react-ui';

import { ErrorNote } from '../planner/PlanBuilderPage';
import { useIsNarrowViewport } from '../use-viewport';
import { AddDevice, RemoteAccessOff } from './AddDevice';
import { DevicesText } from './DevicesText';
import { PairedList } from './PairedList';
import { useDevices, type DevicesPageState } from './use-devices';

export function DevicesPage(): React.JSX.Element {
  const page = useDevices();
  const narrow = useIsNarrowViewport();
  return (
    <Surface level="base" style={{ minHeight: '100%', padding: narrow ? 16 : 32, gap: 24 }}>
      <DevicesText size={32} heading>
        Phones and iPads
      </DevicesText>
      {page.error !== null && <ErrorNote message={page.error} />}
      <DevicesBody page={page} />
    </Surface>
  );
}

function DevicesBody({ page }: { page: DevicesPageState }): ReactNode {
  const { reply } = page;
  if (reply === null) {
    return (
      <DevicesText size={20}>
        Open this page on the Mac. Phones and iPads are paired and revoked there.
      </DevicesText>
    );
  }
  // No `remoteAccess` yet means the server is still starting its second port.
  if (reply === undefined || reply.remoteAccess === null) {
    return page.error === null ? <Spinner /> : null;
  }
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}>
      {reply.address === null ? (
        <RemoteAccessOff reason={reply.remoteAccess.reason} />
      ) : (
        <AddDevice page={page} address={reply.address} />
      )}
      <PairedList devices={reply.devices} now={page.now} onRevoke={page.revoke} />
    </View>
  );
}
