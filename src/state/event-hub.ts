// The one event publisher of a process (VW-1279). It exists before any client does and outlives
// them all, because a slot's wiring keeps the publisher it saw when its unit connected
// (`wireBridgeForSlot`).
//
// It reads the process's client list on every event. A client that joins later hears the units
// that were already connected, and one that has left is sent nothing more.

import type { ClientConnection, ClientId } from '../client-connection.js';
import {
  slotScopedPublisher,
  type ChannelEvent,
  type ChannelPublisher,
} from './channel-publisher.js';

/** What the event bridge sends its resource-updated hints through. One client's server fits too. */
export interface ResourceNotifier {
  readonly server: { sendResourceUpdated(params: { uri: string }): Promise<void> };
}

type Client = Pick<ClientConnection, 'channels' | 'server'>;

export class EventHub implements ChannelPublisher, ResourceNotifier {
  private tap: ((event: ChannelEvent) => void) | undefined;

  constructor(
    private readonly clients: ReadonlyMap<ClientId, Client>,
    private readonly nowIso: () => string = () => new Date().toISOString(),
  ) {}

  /**
   * Observe every push exactly as it goes to a client, `at` included, also when no client is
   * there: the session journal's tee (VW-1059). The observer must not throw.
   */
  setTap(tap: (event: ChannelEvent) => void): void {
    this.tap = tap;
  }

  publish(event: ChannelEvent): void {
    // Stamped here, so every client and the journal record the same moment.
    const stamped = { content: event.content, meta: { at: this.nowIso(), ...event.meta } };
    for (const { channels } of this.clients.values()) channels.publish(stamped);
    this.tap?.(stamped);
  }

  forSlot(slotId: string): ChannelPublisher {
    return slotScopedPublisher(this, slotId);
  }

  readonly server = {
    sendResourceUpdated: async (params: { uri: string }): Promise<void> => {
      const sends = [...this.clients.values()].map(({ server }) =>
        server.server.sendResourceUpdated(params),
      );
      await Promise.all(sends);
    },
  };
}
