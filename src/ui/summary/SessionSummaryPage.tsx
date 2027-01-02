/**
 * Session-completion page (VW-120), laid out as one card per exercise (VW-1177).
 *
 * One card per exercise the session TOUCHED — VW-114's `session.set_exercise`
 * means a session routinely spans several, so nothing here assumes one exercise
 * per session; the grouping is done server-side in `session-summary.ts` from each
 * set's own `exerciseId`. Each card reads top to bottom: the plan, every set, how
 * it moved, and next time's load. The optional session check-in (VW-1131) follows
 * the cards, closed until the lifter opens it.
 *
 * Every number and choice comes from `session-summary-model.ts`; the files in
 * `summary/` are markup. Explanations sit behind tips, per titan's design floor.
 *
 * Loads once per session id (a finished session's numbers don't move), so this
 * page does not poll.
 *
 * LAYOUT via `style`, never `className` — react-native-web silently drops
 * Tailwind layout utilities. Same rule the live page follows.
 */
import React, { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { Caption, EmptyState, Spinner, Surface } from '@titan-design/react-ui';

import { dashboardStore } from '../../dashboard/spa/store';
import { useIsPhoneViewport } from '../../dashboard/spa/use-viewport';
import { fetchSessionSummary } from '../../dashboard/spa/planner/planner-client';
import { ErrorNote, PAGE_PADDING } from '../../dashboard/spa/planner/PlanBuilderPage';
import { SPACE } from '../../dashboard/spa/planner/design';
import { ExerciseCards } from './ExerciseCards';
import { SessionCheckinCard } from './SessionCheckinCard';
import { SummaryHeader } from './SummaryHeader';
import type {
  SessionCheckinView,
  SessionSummaryView,
} from '../../dashboard/read-models/session-summary-view';

export function SessionSummaryPage(props: { sessionId: string }): React.JSX.Element {
  const summary = useStore(dashboardStore, (s) => s.sessionSummary);
  const error = useStore(dashboardStore, (s) => s.plannerError);
  const absent = useSummaryLoad(props.sessionId);

  if (error !== null)
    return (
      <PagePlane>
        <ErrorNote message={error} />
      </PagePlane>
    );
  if (absent) {
    return (
      <PagePlane>
        {props.sessionId === 'latest' ? (
          <EmptyState title="No sessions yet" description="Finish a session to see it here." />
        ) : (
          <EmptyState title="Session not found" />
        )}
      </PagePlane>
    );
  }
  if (summary === null) {
    return (
      <PagePlane>
        <Spinner />
        <Caption color="secondary">Loading session summary…</Caption>
      </PagePlane>
    );
  }
  return <Cards summary={summary} />;
}

/** Fetches the summary into the store; true once the route answered that there is none. */
function useSummaryLoad(sessionId: string): boolean {
  const [absent, setAbsent] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setAbsent(false);
    forgetOtherSummary(sessionId);
    void fetchSessionSummary(sessionId).then(
      (loaded) => {
        if (cancelled) return;
        setAbsent(loaded === null);
        dashboardStore.getState().applyPlanner({ sessionSummary: loaded, plannerError: null });
      },
      (err: unknown) => {
        if (cancelled) return;
        dashboardStore
          .getState()
          .applyPlanner({ sessionSummary: null, plannerError: (err as Error).message });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sessionId]);
  return absent;
}

/** Another workout's numbers never stand in while this one's are read. */
function forgetOtherSummary(sessionId: string): void {
  const { sessionSummary, applyPlanner } = dashboardStore.getState();
  if (sessionSummary === null || sessionSummary.session.id === sessionId) return;
  applyPlanner({ sessionSummary: null, plannerError: null });
}

/** Puts a saved check-in on the loaded summary, unless another session has replaced it. */
function storeCheckin(sessionId: string, checkin: SessionCheckinView): void {
  const { sessionSummary, applyPlanner } = dashboardStore.getState();
  if (sessionSummary?.session.id !== sessionId) return;
  applyPlanner({ sessionSummary: { ...sessionSummary, checkin } });
}

function PagePlane(props: { children: React.ReactNode }): React.JSX.Element {
  const padding = useIsPhoneViewport() ? SPACE.sm : PAGE_PADDING;
  return (
    <Surface level="base" style={{ minHeight: '100%', padding, gap: SPACE.md }}>
      {props.children}
    </Surface>
  );
}

function Cards(props: { summary: SessionSummaryView }): React.JSX.Element {
  const displayUnit = useStore(dashboardStore, (s) => s.displayUnit);
  const { exercises, session, checkin } = props.summary;
  return (
    <PagePlane>
      <SummaryHeader summary={props.summary} displayUnit={displayUnit} />
      {exercises.length === 0 ? (
        <EmptyState
          title="No sets recorded"
          description="This session ended without a completed set."
        />
      ) : (
        <ExerciseCards exercises={exercises} displayUnit={displayUnit} />
      )}
      {checkin !== undefined && (
        <SessionCheckinCard
          key={session.id}
          sessionId={session.id}
          checkin={checkin}
          onSaved={(saved) => storeCheckin(session.id, saved)}
        />
      )}
    </PagePlane>
  );
}
