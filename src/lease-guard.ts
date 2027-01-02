// Lease enforcement (VMCP-01.61).
//
// Applied per connection, AFTER the real handlers are installed: every
// WRITE-classified tool gets wrapped so the call first acquires — or is refused
// — the device write-lease. READ tools are left untouched, which is what keeps
// an observer session useful.
//
// Wrapping here rather than inside each tool file means enforcement cannot be
// forgotten when a tool is added: `TOOL_ACCESS` is exhaustive over `ToolName`
// (tsc rejects a missing entry), so a new tool is classified before it can
// register, and classification is what drives the wrap.
//
// `RegisteredTool.update({ callback })` writes through to `.handler` and leaves
// `inputSchema` alone (verified against the SDK's `_createRegisteredTool`), so
// wrapping does not disturb argument validation.
//
// SAFETY — the Tier-A stop-phrase path is NOT gated, by design. When the voice
// listener hears a stop word it calls `unloadSlotInTime` / `speak` directly (see
// `makeVoiceSafety` in client-connection.ts), never through the `device.unload`
// or `system.speak` TOOLS, so it does not pass through this guard. That is the
// correct behaviour and must stay that way: a lease dispute is a coordination
// problem, but a person under motor load who says "stop" is a physical one, and
// an emergency unload must never wait on arbitration.

import type { RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { errorResult, type ToolResult } from './tools/helpers.js';
import { slotsWithTheirBar } from './tools/held-bar.js';
import { toolAccess, type ToolName } from './tool-registry.js';
import type { WriteToolName } from './actions/command-summary.js';
import { isDeviceCommand } from './state/device-command-gate.js';
import type { ServerState, SlotState } from './state/server-state.js';
import { isReleaseHeld, releasePendingMessage, unloadsAnswered } from './state/unload-hold.js';
import type { ClientId } from './client-connection.js';
import type { LeaseDenied } from './state/write-lease.js';

/**
 * Tools exempt from the lease check.
 *
 * The `system.lease_*` trio must stay callable without the lease — gating the
 * tool you use to obtain the lease is a deadlock. They are still classified
 * `write` in `TOOL_ACCESS`, because that table describes what a tool DOES, not
 * whether it is gated; conflating the two would make the table lie.
 */
export const LEASE_EXEMPT_TOOLS: ReadonlySet<ToolName> = new Set<ToolName>([
  // `system.lease_status` is deliberately absent: it is classified `read`, so
  // the guard never considers it and an entry here would be unreachable.
  'system.lease_acquire',
  'system.lease_release',

  // SAFETY — the load-REDUCING tools. Gating these meant a second session
  // could not stop the machine: its only route was
  // `system.lease_acquire {force:true}`, which this very module answers with
  // LEASE_HELD_ENGAGED so a host can demand user confirmation first. That put
  // an emergency unload behind an extra tool call and possibly a prompt.
  //
  // The Tier-A voice path does not cover this gap either: `system.listen_start`
  // is itself a gated write, so the ungated stop-phrase path only exists for
  // whoever already holds the lease.
  //
  // Both of these can only ever REMOVE load, so letting any client call them is
  // strictly safer than the alternative. They stay classified `write` in
  // TOOL_ACCESS, which describes what a tool DOES, not whether it is gated.
  'device.unload',
  'device.exit_guided_load',
  'bilateral.unload',
  // NOT `device.disconnect`, despite it being in the same family: dropping the
  // BLE link does not drop the load, it removes the ability to command the
  // motor. Ungating it would let one session strand another's loaded cable
  // with no way to release it.
]);

/**
 * Tools that load a unit, start its motor or move it to another slot: refused on a slot whose release is still queued
 * (VW-1198). Everything that releases, ends or disconnects stays available there.
 */
export const LOAD_COMMANDS: ReadonlySet<ToolName> = new Set<ToolName>([
  'device.set_weight',
  'device.set_mode',
  'device.set_chains',
  'device.set_eccentric',
  'device.set_damper_level',
  'device.set_assist_mode',
  'device.set_band_max_force',
  'device.set_isokinetic_target_speed',
  'device.set_isokinetic_ecc_mode',
  'device.set_isokinetic_ecc_speed_limit',
  'device.set_isokinetic_ecc_const_weight',
  'device.set_isokinetic_ecc_overload_weight',
  'device.configure_isokinetic',
  'device.start_guided_load',
  'device.enter_row_mode',
  'device.start_row',
  'device.send_raw',
  'bilateral.cascade',
  'bilateral.start_guided_load',
  'set.start',
  // Switches the unit's mode and back, to show which one it is.
  'slot.identify',
  // Exchanges the clients but not what is recorded on each slot, the hold included.
  'slot.swap',
  'isometric.measure_hold',
  'isometric.measure_max',
  'isometric.measure_imbalance',
]);

// The load-REDUCING tools (`device.unload`, `device.exit_guided_load`) are
// exempt, so stopping the machine never waits on arbitration — see
// LEASE_EXEMPT_TOOLS below.
//
// The lease is checked here at call ENTRY only, and there is no cancellation:
// a WRITE tool that awaits mid-call keeps running after another client
// force-steals the lease. VMCP-01.65 closes that for the multi-step DEVICE
// writers by re-checking the lease epoch after every await — see
// `state/lease-fence.ts` and its call sites in `device-tools.ts` and
// `voice-weight.ts`. `set.start` is handled separately, because
// `surrenderDevice` waits on its `setStartInFlight` latch.
//
// VW-200 closes the blocking half: `isometric.*` and `timer.wait` take the same
// fence and wait on an `AbortSignal` derived from it, so a steal cuts them short
// with LEASE_LOST, and `device.start_guided_load` keeps its fence armed until
// the SDK's poll window ends.
//
// KNOWN LIMITATION (remaining): a write already handed to the SDK cannot be
// un-sent, so a fence bounds the damage to the step already in flight rather
// than eliminating it.

type ToolHandler = (args: unknown, extra?: unknown) => Promise<ToolResult> | ToolResult;

/**
 * Human-readable refusal. This text is what the model relays to the user when
 * two sessions collide, so it names the holder, how long they have had it, and
 * the exact way out — a bare "denied" would leave the model guessing.
 */
function deniedMessage(name: string, denied: LeaseDenied): string {
  if (denied.transferring === true) {
    return (
      `${name} is unavailable: the device is mid-handover between clients and ` +
      `is being unloaded. Retry in a moment. device.unload and ` +
      `device.exit_guided_load remain available if you need to stop the machine now.`
    );
  }
  const heldFor = Math.round(denied.heldForMs / 1000);
  const setNote = denied.pinned
    ? ' That session is actively driving the device right now.'
    : ' The device is idle.';
  return (
    `${name} needs the device write-lease, which is held by client ` +
    `${denied.holder.clientId} (for ${heldFor}s).${setNote} ` +
    `Read-only tools still work. To take control, call system.lease_acquire ` +
    `with force: true — if a set is in progress the device is unloaded first.`
  );
}

/**
 * Distinguish the three refusal situations, because the right response differs:
 * a transfer means "retry in a moment", an engaged holder means "someone is
 * attached to the machine — confirm before taking it", and a plain hold means
 * "the device is idle, taking it is cheap".
 */
function leaseErrorCode(denied: LeaseDenied): string {
  if (denied.transferring === true) return 'LEASE_TRANSFERRING';
  return denied.pinned ? 'LEASE_HELD_ENGAGED' : 'LEASE_HELD';
}

/** The refusal while a paired screen has the device on loan (VW-1143). */
function lentResult(name: string): ToolResult {
  return errorResult({
    code: 'BUSY',
    message:
      `${name} was not run: the lifter is changing something from a paired screen. ` +
      `Retry in a moment, and read the current load first. device.unload, ` +
      `device.exit_guided_load and bilateral.unload remain available.`,
  });
}

/**
 * The load commands that can switch a motor on. They also wait for an unload that is still
 * running, because one queued behind a release would run after it.
 */
export const MOTOR_START_COMMANDS: ReadonlySet<ToolName> = new Set<ToolName>([
  'set.start',
  'device.start_guided_load',
  'bilateral.start_guided_load',
  'device.enter_row_mode',
  'device.start_row',
  'device.send_raw',
  'isometric.measure_hold',
  'isometric.measure_max',
  'isometric.measure_imbalance',
]);

/**
 * The slots a call would load, with the other side of a shared bar. A call that names no slot
 * may reach every one.
 */
async function slotsInReach(args: unknown, state: ServerState): Promise<SlotState[]> {
  const all = [...state.slots.values()];
  const { slot: one, slots, exerciseId } = (args ?? {}) as Record<string, unknown>;
  const ids = one !== undefined ? [one] : Array.isArray(slots) ? slots : undefined;
  if (ids === undefined) return all;
  const named = all.filter((slot) => ids.includes(slot.slotId));
  return slotsWithTheirBar(state, named, typeof exerciseId === 'string' ? exerciseId : undefined);
}

function releasePendingResult(held: SlotState, args: unknown): ToolResult {
  const { slot } = (args ?? {}) as Record<string, unknown>;
  const onItsBar = slot !== undefined && slot !== held.slotId;
  const message = releasePendingMessage(held.slotId);
  return errorResult({
    code: 'RELEASE_PENDING',
    message: onItsBar
      ? `${message} Slot \`${String(slot)}\` is on one bar with it, so it must not be loaded either.`
      : message,
  });
}

/** Count a device command as running for as long as its handler does. */
function counted(name: WriteToolName, inner: ToolHandler, state: ServerState): ToolHandler {
  if (!isDeviceCommand(name)) return inner;
  return (args, extra) => state.lease.commands.run(() => inner(args, extra));
}

/** Wrap one handler so it acquires the lease before running. */
function leaseGuarded(
  name: WriteToolName,
  inner: ToolHandler,
  state: ServerState,
  self: ClientId,
): ToolHandler {
  return async (args: unknown, extra?: unknown): Promise<ToolResult> => {
    // First, so that no await below lets the lease move before the command runs.
    const reach = LOAD_COMMANDS.has(name) ? await slotsInReach(args, state) : [];
    if (MOTOR_START_COMMANDS.has(name)) await Promise.all(reach.map(unloadsAnswered));
    // Before `tryAcquire`: taking a free lease would revoke the loan.
    if (isDeviceCommand(name) && state.lease.isLent()) return lentResult(name);
    const decision = state.lease.tryAcquire(self);
    if (!decision.ok) {
      // Distinct code for the engaged case so a host can require explicit user
      // confirmation before stealing a device someone is attached to, rather
      // than treating it like an idle handover.
      return errorResult({
        code: leaseErrorCode(decision),
        message: deniedMessage(name, decision),
      });
    }
    const held = reach.find(isReleaseHeld);
    if (held !== undefined) return releasePendingResult(held, args);
    return inner(args, extra);
  };
}

/**
 * Wrap every gated WRITE tool on this connection, and count every device
 * command as it runs. An exempt tool is only counted, never refused.
 *
 * Call once, after the real handlers are installed — wrapping a placeholder
 * would gate the `STARTING` response instead of the real work, and wrapping
 * twice would stack two acquisitions per call.
 */
export function applyLeaseGuard(
  placeholders: Map<string, RegisteredTool>,
  state: ServerState,
  self: ClientId,
): void {
  for (const [name, tool] of placeholders) {
    // A non-undefined access class proves `name` is a known tool, so the cast
    // is sound. The set is keyed on `ToolName` so a typo'd entry in
    // LEASE_EXEMPT_TOOLS is a tsc error rather than a silently gated tool.
    if (toolAccess(name) !== 'write') continue;
    const write = name as WriteToolName;
    const inner = counted(write, tool.handler as ToolHandler, state);
    const callback = LEASE_EXEMPT_TOOLS.has(write)
      ? inner
      : leaseGuarded(write, inner, state, self);
    tool.update({ callback: callback as never });
  }
}
