import { useEffect, useRef, useState, type ComponentRef, type ReactElement } from 'react';
import { Animated, Easing, View } from 'react-native';

import type { HoldAreaProps, HoldProgressProps } from './hold-parts';
import { HOLD_MS } from './hold-rules';
import { useHold } from './use-hold.native';

export function HoldArea({ isDisabled, onHolding, onHeld, children }: HoldAreaProps): ReactElement {
  const button = useRef<ComponentRef<typeof View>>(null);
  const hold = useHold(onHeld, onHolding, button);
  return (
    <View
      ref={button}
      testID="hold-area"
      {...(isDisabled ? {} : hold)}
      style={{ flex: 1, flexDirection: 'row' }}
    >
      {children}
    </View>
  );
}

/** Fills the button from the left over the second the hold takes. */
export function HoldProgress({ isHolding, color }: HoldProgressProps): ReactElement {
  const [filled] = useState(() => new Animated.Value(0));
  useEffect(() => {
    filled.setValue(0);
    if (!isHolding) return;
    const fill = Animated.timing(filled, {
      toValue: 1,
      duration: HOLD_MS,
      easing: Easing.linear,
      useNativeDriver: false,
    });
    fill.start();
    return () => fill.stop();
  }, [isHolding, filled]);
  const width = filled.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });
  return (
    <Animated.View
      testID="hold-progress"
      style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width, backgroundColor: color }}
    />
  );
}
