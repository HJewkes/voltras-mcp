import { useStore } from 'zustand';
import { dashboardStore } from '../../../src/dashboard/spa/store';

/** From Start until End, across every set and rest. */
export const useWorkoutOpen = (): boolean =>
  useStore(dashboardStore, ({ snapshot }) => Boolean(snapshot?.session));
