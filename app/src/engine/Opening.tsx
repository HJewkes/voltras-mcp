import { Spinner } from '@titan-design/react-ui';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Words } from '../../../src/ui/planner/parts/Words';

/** While the store is opened, and brought up to date after a new version of the app. */
export const Opening = () => (
  <Middle>
    <Spinner />
  </Middle>
);

export const NotOpen = ({ onTryAgain }: { onTryAgain: () => void }) => (
  <Middle>
    <Words size={19}>Your workouts could not be opened. Nothing was deleted.</Words>
    <Act onPress={onTryAgain}>Try again</Act>
  </Middle>
);

const Middle = ({ children }: { children: ReactNode }) => (
  <View
    className="bg-background-base"
    style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24 }}
  >
    {children}
  </View>
);
