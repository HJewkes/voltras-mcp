// The local voice weight fast-path (VMCP-02.87).
//
// Tier-A safety proved the pattern: recognize, act, then tell the model what
// happened. This does the same for weight changes, with no model turn.
//
// The parser (src/voice/weight-command.ts) decides WHAT was said, and
// `control/spoken-load.ts` decides WHETHER it may be done, by the rules a tap on
// the dashboard passes (VW-1263). This keeps what "cancel" goes back to, answers
// the lifter, and tells the model. A change that was not made also reaches the
// model as an ordinary `voice_input`, plus a loud `voice_command_rejected`.

import type { HeldLoad, SpokenAsk, SpokenLoad } from '../control/spoken-load.js';
import type { CommandResult } from '../control/run-command.js';
import { mapSdkError } from '../errors.js';
import {
  buildVoiceCommandAppliedPayload,
  buildVoiceCommandRejectedPayload,
  buildVoiceInputPayload,
} from '../state/channel-payloads.js';
import type { ChannelPublisher } from '../state/channel-publisher.js';
import type { LeaseFence } from '../state/lease-fence.js';
import type { WeightCommand } from '../voice/weight-command.js';

/** Server-provided hooks, built from `ServerState` by `makeVoiceWeight`. */
export interface VoiceWeightContext {
  /** Connected slots only, in slot-map order. */
  slots(): string[];
  /** `ok` only once every unit has reported the new load. Its result is a {@link SpokenLoad}. */
  change(ask: SpokenAsk): Promise<CommandResult>;
  /** Whether a set is open or a unit reads loaded, so somebody may need the mic to hear "stop". */
  isLifting(): boolean;
  say(text: string): void;
}

export interface VoiceCommandEvent {
  command: WeightCommand;
  transcript: string;
  sttModel: string;
  latencyMs: number;
  audioDurationMs: number;
}

type NotDone = Exclude<CommandResult, { outcome: 'ok' }>;

/**
 * Build the per-listener handler. The closure holds what the units had before the
 * last confirmed spoken change, which is what "cancel" goes back to. It is
 * deliberately not persisted — an undo only makes sense within the arming that
 * produced the change.
 */
export function createWeightFastPath(
  channels: ChannelPublisher,
  context: VoiceWeightContext | null,
  leaseFence: LeaseFence | null = null,
): (event: VoiceCommandEvent) => Promise<void> {
  let held: HeldLoad | null = null;
  return async (event: VoiceCommandEvent): Promise<void> => {
    if (context === null) return reject(channels, event, NO_CONTEXT);
    const [slot] = context.slots();
    if (slot === undefined) return refuse(channels, context, event, NO_UNIT);
    // VMCP-01.65: the fence was taken when the mic was armed, which is when
    // this session last proved it held the device, so re-check before writing.
    // `lease_lost` alone here: relaying the transcript as a rejection would only
    // invite a write that would also be refused.
    if (leaseFence !== null && !leaseFence.intact()) return leaseFence.report(slot);
    const ask = askFor(event.command, held);
    if (ask === null) return refuse(channels, context, event, NOTHING_TO_UNDO);
    const answer = await context.change(ask).catch(failedBy);
    if (answer.outcome === 'refused') return refuse(channels, context, event, answer);
    // Not confirmed means nobody knows what the units hold, so there is nothing to go back to.
    held = null;
    if (answer.outcome === 'failed') return refuse(channels, context, event, answer);
    const load = answer.result as SpokenLoad;
    if (ask.kind !== 'back') held = load.before;
    publishApplied(channels, event, load);
    answerAloud(context, sayLoad(load));
  };
}

const NO_CONTEXT: NotDone = {
  outcome: 'refused',
  error: 'no_weight_context',
  message: 'Spoken weight changes are not wired in this server.',
};
const NO_UNIT: NotDone = {
  outcome: 'refused',
  error: 'no_connected_slot',
  message: 'No unit is connected.',
};
const NOTHING_TO_UNDO: NotDone = {
  outcome: 'refused',
  error: 'nothing_to_undo',
  message: 'There is no earlier load to go back to.',
};

/** `null` for a "cancel" with nothing to go back to. */
function askFor(command: WeightCommand, held: HeldLoad | null): SpokenAsk | null {
  const side = command.slot;
  switch (command.kind) {
    case 'absolute':
      return { kind: 'to', lbs: command.lbs, side };
    case 'relative':
      return { kind: 'by', deltaLbs: command.deltaLbs, side };
    case 'step':
      return { kind: 'step', sign: command.sign, side };
    case 'undo':
      return held === null ? null : { kind: 'back', held, side };
  }
}

function failedBy(err: unknown): NotDone {
  const { code, message } = mapSdkError(err);
  return { outcome: 'failed', error: code, message };
}

/** "70 total, 35 each." on a shared bar. */
export function sayLoad({ perUnitLbs, slots, isBar }: SpokenLoad): string {
  if (isBar) return `${String(perUnitLbs * 2)} total, ${String(perUnitLbs)} each.`;
  return slots.length > 1 ? `${String(perUnitLbs)} each.` : `${String(perUnitLbs)}.`;
}

/** The mic hears nothing while the server speaks, so a reply could swallow a "stop". */
function answerAloud(context: VoiceWeightContext, text: string): void {
  if (!context.isLifting()) context.say(text);
}

function refuse(
  channels: ChannelPublisher,
  context: VoiceWeightContext,
  event: VoiceCommandEvent,
  why: NotDone,
): void {
  reject(channels, event, why);
  answerAloud(context, why.outcome === 'failed' ? NOT_CONFIRMED : why.message);
}

const NOT_CONFIRMED = "Not confirmed. Do not lift. Check the unit's screen.";

function publishApplied(
  channels: ChannelPublisher,
  { command, transcript }: VoiceCommandEvent,
  { perUnitLbs, slots, isBar, before }: SpokenLoad,
): void {
  channels.publish(
    buildVoiceCommandAppliedPayload({
      slots,
      kind: command.kind === 'step' ? 'relative' : command.kind,
      perUnitLbs,
      isBar,
      previousPerUnitLbs: before?.perUnitLbs ?? null,
      transcript,
    }),
  );
}

function reject(channels: ChannelPublisher, event: VoiceCommandEvent, why: NotDone): void {
  channels.publish(
    buildVoiceCommandRejectedPayload({
      transcript: event.transcript,
      reason: why.error,
      detail: why.message,
      isUnconfirmed: why.outcome === 'failed',
    }),
  );
  channels.publish(
    buildVoiceInputPayload(
      event.transcript,
      event.latencyMs,
      event.sttModel,
      event.audioDurationMs,
    ),
  );
}
