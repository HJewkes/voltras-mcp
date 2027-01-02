import { type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { useStore } from 'zustand';
import { Surface, getSemanticColors } from '@titan-design/react-ui';

import { LOAD_LINES as LINES, WORKOUT_LINES } from '../../coach-copy/dashboard.js';
import { fillSlots } from '../../coach-copy/fill.js';
import { allowsRelease, type Snapshot } from '../../dashboard/spa/adapter';
import { BigButton } from '../live/BigButton';
import { dashboardStore } from '../../dashboard/spa/store';
import { HEADING, Line, Marked, Row } from './card-parts';
import { isLocked, lockStore, unlock } from './control-lock';
import { HoldButton } from './HoldButton';
import { cancelLoad, confirmLoad, loadStore, tapLoad } from './load-taps';
import {
  firstTarget,
  readLoadView,
  retryLoad,
  STEP_LBS,
  type LoadTarget,
  type LoadView,
} from './load-view';
import { loadWords, refusalWords, shortLoad, totalWords } from './load-words';
import { isReleaseShown, releaseStore } from './release-load';
import { UnitsJoinedQuestion } from './UnitsJoinedQuestion';
import { useLoadDoubt } from './use-load-card';

const HAIRLINE = getSemanticColors('dark')['hairline-default'];

export interface Size {
  height: number;
  fontSize: number;
  number: number;
  unit: number;
  title: number;
  alert: number;
  body: number;
}
const PHONE: Size = {
  height: 68,
  fontSize: 22,
  number: 32,
  unit: 17,
  title: 18,
  alert: 24,
  body: 16,
};
const BIG: Size = {
  height: 72,
  fontSize: 26,
  number: 38,
  unit: 20,
  title: 20,
  alert: 28,
  body: 17,
};

/**
 * The planned load, what the units are set to, and the buttons that change it (VW-1143, approved
 * picture). While a load is not confirmed, that message takes the card's place.
 */
export function LoadCard({ isPhone }: { isPhone: boolean }): ReactElement | null {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const question = useStore(loadStore, (s) => s.question);
  const unconfirmed = useLoadDoubt();
  const view = readLoadView(snapshot);
  const size = isPhone ? PHONE : BIG;
  if (unconfirmed !== null) return <Unconfirmed {...{ unconfirmed, view, size }} />;
  if (view === null) return null;
  if (view.ask !== null) {
    return (
      <Card>
        <UnitsJoinedQuestion {...{ ask: view.ask, size }} unlock={<Unlock size={size} />} />
      </Card>
    );
  }
  return (
    <Card>
      {question !== null ? (
        <Question {...{ question, view, size }} />
      ) : (
        <Loads {...{ view, size, isReturn: isLighterStart(snapshot) }} />
      )}
    </Card>
  );
}

/** The card above the stage: before a first set, or as "Not confirmed" wherever else it is due. */
export function StageLoadCard({ isPhone }: { isPhone: boolean }): ReactElement {
  return (
    <View style={{ padding: isPhone ? 16 : 20 }}>
      <LoadCard isPhone={isPhone} />
    </View>
  );
}

function isLighterStart(snapshot: Snapshot | null): boolean {
  const offer = snapshot?.offeredLoad;
  return offer?.kind === 'offer' && offer.basis === 'return_load';
}

function Loads({
  view,
  size,
  isReturn,
}: {
  view: LoadView;
  size: Size;
  isReturn: boolean;
}): ReactElement {
  const isShut = useStore(lockStore, isLocked);
  const answer = useStore(loadStore, (s) => s.answer);
  const isSending = useStore(loadStore, (s) => s.sending !== null);
  const { units, plannedLbs, nowLbs } = view;
  const isApplied = plannedLbs !== null && plannedLbs === nowLbs;
  const hasMessage = isSending || answer !== null || view.noOffer !== null;
  const hint = units === 'one' ? {} : { hint: LINES.eachUnit.text };
  const button = { size, isSending };
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 14 }}>
        {view.first !== null ? (
          <FirstWeight {...{ ...button, view, isShut }} first={view.first} />
        ) : (
          <Half title={isReturn ? LINES.lighterStart.text : LINES.planned.text}>
            <Amount lbs={plannedLbs} units={units} size={size} />
            {!isShut && <ApplyButton {...{ ...button, isApplied }} target={view.apply} />}
          </Half>
        )}
        <View style={{ width: 1, backgroundColor: HAIRLINE }} />
        <Half title={units === 'one' ? LINES.nowOne.text : LINES.nowBoth.text}>
          <Amount lbs={nowLbs} units={units} size={size} />
          {/* Beside a first weight, a second pair of steps would be mistaken for its own. */}
          {!isShut && view.first === null && (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <LoadButton {...button} {...hint} label={LINES.lighter.text} target={view.lighter} />
              <LoadButton {...button} {...hint} label={LINES.heavier.text} target={view.heavier} />
            </View>
          )}
        </Half>
      </View>
      {isShut && <Unlock size={size} />}
      {units === 'bar' && !isShut && !hasMessage && (
        <Line size={size.body} isDim>
          {LINES.barNote.text}
        </Line>
      )}
      <Message size={size} noOffer={whyNoOffer(view)} />
    </>
  );
}

type ButtonProps = { size: Size; isSending: boolean };

function ApplyButton({
  isApplied,
  target,
  ...button
}: ButtonProps & { isApplied: boolean; target: LoadTarget | null }): ReactElement {
  return (
    <LoadButton
      {...button}
      label={isApplied ? LINES.applied.text : LINES.apply.text}
      target={isApplied ? null : target}
      isBrand
    />
  );
}

/** The steps move the number on the card only. The units get it from Apply, as a planned one. */
function FirstWeight({
  view,
  first,
  isShut,
  ...button
}: ButtonProps & {
  view: LoadView;
  first: NonNullable<LoadView['first']>;
  isShut: boolean;
}): ReactElement {
  const draft = useStore(loadStore, (s) => s.draft);
  const { size, isSending } = button;
  const { lift, units, nowLbs } = view;
  const picked = draft?.lift === lift ? draft.lbs : first.minLbs;
  const lbs = Math.min(picked, first.maxLbs);
  const step = (label: string, toLbs: number): ReactElement => (
    <BigButton
      label={label}
      {...(units === 'one' ? {} : { hint: LINES.eachUnit.text })}
      accessibilityLabel={`${LINES.first.text} ${label}`}
      height={size.height}
      fontSize={size.fontSize}
      isDisabled={isSending || firstTarget(view, toLbs) === null}
      onPress={() => loadStore.setState({ draft: { lift, lbs: toLbs }, answer: null })}
    />
  );
  return (
    <Half title={LINES.first.text}>
      <Amount lbs={lbs} units={units} size={size} />
      {!isShut && (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {step(LINES.lighter.text, lbs - STEP_LBS)}
          {step(LINES.heavier.text, lbs + STEP_LBS)}
        </View>
      )}
      {!isShut && (
        <ApplyButton {...button} isApplied={lbs === nowLbs} target={firstTarget(view, lbs)} />
      )}
    </Half>
  );
}

const whyNoOffer = ({ noOffer, first }: LoadView): string | null =>
  noOffer === null || first === null ? noOffer : `${noOffer} ${LINES.startLight.text}`;

function Half({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
      <Line size={14} isDim weight="700">
        {title}
      </Line>
      {children}
    </View>
  );
}

/** One unit's setting, or a bar's total with each unit's share under it. */
function Amount({
  lbs,
  units,
  size,
}: {
  lbs: number | null;
  units: LoadView['units'];
  size: Size;
}): ReactElement {
  const isBar = units === 'bar';
  const [number, ...rest] = (lbs === null ? '—' : loadWords(lbs, units)).split(' ');
  // `80 lb total (40 each)`: the share goes on its own line.
  const [unit = '', share] = rest.join(' ').split(/ (?=\()/);
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
        <Line size={size.number} weight="700" font={HEADING}>
          {number!}
        </Line>
        <Line size={size.unit} isDim>
          {unit}
        </Line>
      </View>
      {isBar && (
        <Line size={size.body} isDim>
          {share ?? ' '}
        </Line>
      )}
    </View>
  );
}

function LoadButton({
  label,
  hint,
  target,
  size,
  isSending,
  isBrand = false,
}: {
  label: string;
  hint?: string;
  target: LoadTarget | null;
  size: Size;
  isSending: boolean;
  isBrand?: boolean;
}): ReactElement {
  return (
    <View style={{ flex: isBrand ? undefined : 1, flexDirection: 'row' }}>
      <BigButton
        label={label}
        {...(hint === undefined ? {} : { hint, accessibilityLabel: `${label} ${hint}` })}
        height={size.height}
        fontSize={size.fontSize}
        tone={isBrand ? 'brand' : 'neutral'}
        isDisabled={isSending || target === null}
        onPress={() => target !== null && tapLoad(target)}
      />
    </View>
  );
}

function Message({ size, noOffer }: { size: Size; noOffer: string | null }): ReactElement | null {
  const { answer, sending } = useStore(loadStore);
  if (sending !== null) return <Sending target={sending} size={size} />;
  if (answer === null) {
    if (noOffer === null) return null;
    return <Told tone="warning" size={size} title={LINES.noOffer.text} detail={noOffer} />;
  }
  if (answer.outcome === 'refused') {
    return <Told tone="warning" size={size} {...refusalWords(answer.error)} />;
  }
  const { toLbs, units } = answer.target;
  return (
    <Told tone="good" size={size} title={LINES.confirmed.text} detail={loadWords(toLbs, units)} />
  );
}

function Told({
  tone,
  size,
  title,
  detail,
}: {
  tone: 'good' | 'warning';
  size: Size;
  title: string;
  detail: string;
}): ReactElement {
  return (
    <Marked tone={tone} testID="load-message">
      <Line size={size.title} weight="700">
        {title}
      </Line>
      <Line size={size.body}>{detail}</Line>
    </Marked>
  );
}

function Sending({ target, size }: { target: LoadTarget; size: Size }): ReactElement {
  const load = loadWords(target.toLbs, target.units);
  return (
    <Marked tone="quiet" testID="load-message">
      <Line size={size.title} weight="700">
        {fillSlots(LINES.sending.text, { load })}
      </Line>
    </Marked>
  );
}

/** A phone's second tap. What it sends is the load on this button, and nothing newer. */
function Question({
  question,
  view,
  size,
}: {
  question: LoadTarget;
  view: LoadView | null;
  size: Size;
}): ReactElement {
  const { toLbs, units } = question;
  const nowLbs = view?.nowLbs ?? null;
  return (
    <View testID="load-question" style={{ gap: 12 }}>
      <Line size={size.title + 2} weight="700">
        {fillSlots(LINES.ask.text, { load: loadWords(toLbs, units) })}
      </Line>
      {nowLbs !== null && (
        <Line size={size.body} isDim>
          {fillSlots(LINES.askNow.text, { load: loadWords(nowLbs, units) })}
        </Line>
      )}
      <Row>
        <BigButton
          label={WORKOUT_LINES.cancel.text}
          height={size.height}
          fontSize={size.fontSize}
          onPress={cancelLoad}
        />
        <BigButton
          label={fillSlots(LINES.yes.text, { load: shortLoad(toLbs, units) })}
          tone="brand"
          height={size.height}
          fontSize={size.fontSize}
          onPress={() => void confirmLoad()}
        />
      </Row>
    </View>
  );
}

function Unconfirmed({
  unconfirmed,
  view,
  size,
}: {
  unconfirmed: LoadTarget;
  view: LoadView | null;
  size: Size;
}): ReactElement {
  const { question, sending, answer } = useStore(loadStore);
  const isShut = useStore(lockStore, isLocked);
  const retry = view === null ? null : retryLoad(unconfirmed, view);
  const load = loadWords(unconfirmed.toLbs, unconfirmed.units);
  const canRelease = useCanRelease();
  const look = unconfirmed.slots.length > 1 ? LINES.checkBoth.text : LINES.checkUnit.text;
  const whereToLook = retry === null && canRelease ? `${look} ${LINES.orRelease.text}` : look;
  return (
    <Card>
      <Marked tone="warning" testID="load-unconfirmed">
        <Line size={size.alert} weight="700" font={HEADING}>
          {LINES.notConfirmed.text}
        </Line>
        <Line size={size.title}>{whereToLook}</Line>
      </Marked>
      <Line size={size.body} isDim>
        {fillSlots(LINES.tried.text, { load })}
      </Line>
      {(sending !== null || answer !== null) && <Message size={size} noOffer={null} />}
      {question !== null ? (
        <Question {...{ question, view, size }} />
      ) : (
        retry !== null &&
        (isShut ? (
          <Unlock size={size} />
        ) : (
          <Row>
            <LoadButton
              label={retryLabel(unconfirmed, retry)}
              target={retry}
              size={size}
              isSending={sending !== null}
            />
          </Row>
        ))
      )}
    </Card>
  );
}

/** Whether the page has its "Release load" button up. The card names it only then. */
function useCanRelease(): boolean {
  const { snapshot, status } = useStore(dashboardStore);
  const isDue = useStore(releaseStore, (s) => isReleaseShown(s, { snapshot, status }));
  return allowsRelease(snapshot) && isDue;
}

/**
 * "Again" only for the very load that was tried, on the lift it was tried on. Any other load is
 * given in full, because nothing else on the card says it.
 */
function retryLabel(tried: LoadTarget, retry: LoadTarget): string {
  const { toLbs, units } = retry;
  return retry.lift === tried.lift && toLbs === tried.toLbs
    ? fillSlots(LINES.again.text, { load: totalWords(toLbs, units) })
    : fillSlots(LINES.yes.text, { load: loadWords(toLbs, units) });
}

function Unlock({ size }: { size: Size }): ReactElement {
  const isHolding = useStore(loadStore, (s) => s.isHolding);
  return (
    <Row>
      <HoldButton
        label={WORKOUT_LINES.unlock.text}
        hint={WORKOUT_LINES.unlockHint.text}
        height={size.height}
        fontSize={size.fontSize}
        isHolding={isHolding}
        onHolding={(held) => loadStore.setState({ isHolding: held })}
        onHeld={unlock}
      />
    </Row>
  );
}

function Card({ children }: { children: ReactNode }): ReactElement {
  return (
    <Surface raise={1} testID="load-card" style={{ padding: 14, gap: 12 }}>
      {children}
    </Surface>
  );
}
