/**
 * `#/weight` fetch wrapper (VW-1010, V1). Reached only from the bodyweight card on `#/goals`:
 * it is not on the rail and nothing opens it by itself, so the wall never shows it unasked.
 *
 * Weigh-ins arrive at most a few times a day, so the page re-reads slowly.
 */
import React, { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { Spinner, Surface } from '@titan-design/react-ui';

import type { WeightOverview } from '../../read-models/weight-overview.js';
import { ErrorNote, PAGE_PADDING } from '../planner/PlanBuilderPage.js';
import { dashboardStore } from '../store';
import { useIsNarrowViewport } from '../use-viewport.js';
import { WeightView } from './WeightView.js';

const POLL_INTERVAL_MS = 30_000;

export async function fetchWeightOverview(): Promise<WeightOverview> {
  const res = await fetch('/api/weight', { cache: 'no-store' });
  if (!res.ok) {
    const detail = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(detail?.message ?? `HTTP ${String(res.status)}`);
  }
  return (await res.json()) as WeightOverview;
}

function useWeightPoll(): { data: WeightOverview | null; error: string | null } {
  const [data, setData] = useState<WeightOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const poll = async (): Promise<void> => {
      try {
        const loaded = await fetchWeightOverview();
        if (cancelled) return;
        setData(loaded);
        setError(null);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    };
    void poll();
    const id = setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);
  return { data, error };
}

export function WeightPage(): React.JSX.Element {
  const { data, error } = useWeightPoll();
  const unit = useStore(dashboardStore, (s) => s.displayUnit);
  const narrow = useIsNarrowViewport();
  if (error !== null || data === null) {
    return (
      <Surface level="base" style={{ minHeight: '100%', padding: PAGE_PADDING }}>
        {error !== null ? <ErrorNote message={error} /> : <Spinner />}
      </Surface>
    );
  }
  return <WeightView data={data} unit={unit} narrow={narrow} />;
}
