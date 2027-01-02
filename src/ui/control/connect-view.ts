// What the start screen says about connecting, and which buttons it has (VW-1303). Pure.
//
// The units themselves come before an answer: a unit that was given up on may connect later, and
// then nothing said about it holds any more. Nothing here speaks of a load.

import type { SideReport } from '../../control/connect-units.js';
import { CONNECT_LINES as LINES } from '../../coach-copy/dashboard.js';
import { fillSlots } from '../../coach-copy/fill.js';
import { allowsWorkout, type Snapshot } from '../../dashboard/spa/adapter';
import { limbSide, type LimbSide } from '../../dashboard/spa/limb';
import type { ConnectAnswer } from './connect-taps';
import { noticeWords } from './workout-words';

export interface ConnectChoice {
  /** The side the lifter names with it, or null to look for every saved unit. */
  onlySide: LimbSide | null;
  label: string;
}

export interface ConnectView {
  /** What the last tap left to do. */
  notes: string[];
  choices: ConnectChoice[];
}

export function connectedSides(snapshot: Snapshot): LimbSide[] {
  return snapshot.devices.flatMap((entry) => {
    const side = limbSide(entry);
    return side !== null && entry.device.connected === true ? [side] : [];
  });
}

function countConnected({ devices }: Snapshot): number {
  return devices.filter(({ device }) => device.connected === true).length;
}

/** With nothing to start, whether a tap could still connect a unit, or a Connect is running. */
export function canConnectUnplanned(snapshot: Snapshot | null): boolean {
  if (snapshot === null || !allowsWorkout(snapshot)) return false;
  if (snapshot.session !== null || snapshot.workoutOffer != null) return false;
  return countConnected(snapshot) < 2 || snapshot.connecting != null;
}

export function connectView(snapshot: Snapshot, answer: ConnectAnswer | null): ConnectView {
  const connected = countConnected(snapshot);
  if (connected >= 2) return { notes: [], choices: [] };
  const here = connectedSides(snapshot);
  const open = openReports(answer, here);
  const unnamed = open.filter((report) => needsName(report, answer));
  const names = unnamed.map(({ side }) => ({ onlySide: side, label: LINES[side].text }));
  // With only names left to give, looking again would end in the same question.
  const isNameOnly = open.length > 0 && open.every(({ result }) => result === 'side_unknown');
  const isAskedForOne = answer?.onlySide != null;
  const look = { onlySide: null, label: lookLabel(here) };
  const choices = isNameOnly && !isAskedForOne ? names : [look, ...names];
  return { notes: notesFor(answer, open, here, connected), choices };
}

/** The sides that still need something, as the units are now. */
function openReports(answer: ConnectAnswer | null, here: readonly LimbSide[]): SideReport[] {
  const sides = answer?.result?.sides ?? [];
  return sides.filter(({ side, message }) => message !== null && !here.includes(side));
}

function needsName({ result }: SideReport, answer: ConnectAnswer | null): boolean {
  return result === 'side_unknown' || result === 'other_side' || answer?.onlySide != null;
}

function lookLabel([first, second]: readonly LimbSide[]): string {
  if (first === undefined || second !== undefined) return LINES.connect.text;
  return fillSlots(LINES.connectSide.text, { side: first === 'left' ? 'right' : 'left' });
}

function notesFor(
  answer: ConnectAnswer | null,
  open: readonly SideReport[],
  here: readonly LimbSide[],
  connected: number,
): string[] {
  if (answer === null) return [];
  if (answer.outcome === 'refused') return [refusedWords(answer.error ?? '')];
  if (answer.outcome === 'unknown') return [LINES.noAnswer.text];
  if (answer.result === null) {
    return [(answer.error === 'LEASE_LOST' ? LINES.coachTook : LINES.failed).text];
  }
  const { sides, unknownUnits } = answer.result;
  const isNothingNew =
    answer.outcome === 'ok' && sides.every(({ result }) => result === 'already_connected');
  if (isNothingNew && connected === 1) return [LINES.noOther.text];
  return [...new Set(sideWords(open, here, unknownUnits, answer.onlySide))];
}

function sideWords(
  open: readonly SideReport[],
  here: readonly LimbSide[],
  unknownUnits: number,
  onlySide: LimbSide | null,
): string[] {
  const isBoth = (result: SideReport['result']): boolean =>
    open.length === 2 && open.every((report) => report.result === result);
  if (isBoth('not_found')) return [LINES.noneFound.text];
  if (isBoth('side_unknown')) return [LINES.nameEither.text];
  return open.map(({ side, result, message }) => {
    if (result === 'not_accepted') return fillSlots(LINES.notAccepted.text, { side });
    // "Turn on only this unit" would be wrong beside one that is connected.
    const isBesideOther = result === 'side_unknown' && onlySide === null && here.length === 1;
    if (!isBesideOther) return message ?? '';
    const line = unknownUnits > 1 ? LINES.nameOtherOfMany : LINES.nameOther;
    return fillSlots(line.text, { side, name: LINES[side].text });
  });
}

function refusedWords(error: string): string {
  if (error === 'connecting') return LINES.elsewhere.text;
  return noticeWords({ outcome: 'refused', error }).detail;
}
