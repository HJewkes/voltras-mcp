import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useEffect } from 'react';

const TAG = 'workout';

/** Keeps the screen on for as long as `isWanted`. A phone that refuses keeps its own time. */
export function useStayAwake(isWanted: boolean): void {
  useEffect(() => {
    if (!isWanted) return;
    activateKeepAwakeAsync(TAG).catch(() => undefined);
    return () => void deactivateKeepAwake(TAG).catch(() => undefined);
  }, [isWanted]);
}
