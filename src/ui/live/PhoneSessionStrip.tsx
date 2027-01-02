import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, Text, View, useWindowDimensions } from 'react-native';
import { ChevronRightIcon, Surface, useOnSurfaceColor } from '@titan-design/react-ui';
import {
  SegmentedProgressBar,
  SessionRail,
  type SessionRailProps,
} from '@titan-design/react-ui/workout';
import { BODY_FONT, LABEL_FONT } from '../fonts';

import { PhoneSheet } from './PhoneSheet';
import { withTopOf } from './top-of';

const STRIP_HEIGHT = 56;

/** `8 of 16 sets` when every row has a planned count, else just the sets done. */
export function stripCount(rail: SessionRailProps, isPlanned: boolean): string {
  const done = Math.floor(rail.setsDone ?? 0);
  if (!isPlanned) return `${done} ${done === 1 ? 'set' : 'sets'}`;
  const planned = rail.exercises.reduce((sum, row) => sum + plannedSets(row), 0);
  return `${done} of ${planned} sets`;
}

function plannedSets(row: SessionRailProps['exercises'][number]): number {
  return row.plannedSets ?? row.summary.sets;
}

/**
 * The session rail on a phone (VW-1118, option A): one line above the stage, and the whole rail
 * in a sheet when it is tapped. `below` is what the wide page hangs under the rail.
 */
export function PhoneSessionStrip({
  rail,
  isPlanned,
  below,
}: {
  rail: SessionRailProps;
  isPlanned: boolean;
  below: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  const [clearTop, setClearTop] = useState(0);
  const stripRef = useRef<ComponentRef<typeof View>>(null);
  const { width } = useWindowDimensions();
  const open = (): void => {
    withTopOf(stripRef.current, (top) => {
      setClearTop(top);
      setOpen(true);
    });
  };
  return (
    <View ref={stripRef}>
      <Surface level="background">
        <Pressable
          testID="session-strip"
          role="button"
          onPress={open}
          style={{
            height: STRIP_HEIGHT,
            paddingHorizontal: 16,
            justifyContent: 'center',
            gap: 7,
          }}
        >
          <StripLabel title={rail.title} count={stripCount(rail, isPlanned)} />
          <SegmentedProgressBar
            segments={rail.exercises.map((row) => ({ weight: plannedSets(row) }))}
            value={rail.setsDone ?? 0}
            height={6}
            gap={3}
          />
        </Pressable>
      </Surface>
      <PhoneSheet
        title="Session"
        isOpen={isOpen}
        onClose={() => setOpen(false)}
        clearTop={clearTop}
      >
        <SessionRail {...rail} width={width} />
        {below}
      </PhoneSheet>
    </View>
  );
}

function StripLabel({ title, count }: { title: string; count: string }) {
  const titleColor = useOnSurfaceColor('primary');
  const countColor = useOnSurfaceColor('secondary');
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          color: titleColor,
          fontSize: 15,
          fontFamily: BODY_FONT,
          fontWeight: '600',
        }}
      >
        {title}
      </Text>
      <Text style={{ color: countColor, fontSize: 14, fontFamily: LABEL_FONT }}>{count}</Text>
      <ChevronRightIcon size={18} color={countColor} />
    </View>
  );
}
