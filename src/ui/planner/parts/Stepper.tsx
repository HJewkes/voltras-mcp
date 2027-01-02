import { type ReactElement } from 'react';
import { View } from 'react-native';

import { StepButton } from './Act';
import { Words } from './Words';

interface StepperProps {
  label: string;
  value: number;
  unit?: string;
  step: number;
  min?: number;
  onChange: (value: number) => void;
  isSmall?: boolean;
}

/** A number between two buttons. titan has none. */
export function Stepper(props: StepperProps): ReactElement {
  const { label, value, unit, step, min = 0, onChange, isSmall = false } = props;
  return (
    <View style={{ gap: 4 }}>
      <Words size={15} isDim>
        {label}
      </Words>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: isSmall ? 6 : 10 }}>
        <StepButton
          sign="−"
          label={`${label}, less`}
          isDisabled={value - step < min}
          onPress={() => onChange(value - step)}
        />
        <View style={{ minWidth: isSmall ? 50 : 92, alignItems: 'center' }}>
          <Words isTitle size={24}>
            {String(value)}
          </Words>
          {unit !== undefined && (
            <Words size={14} isDim>
              {unit}
            </Words>
          )}
        </View>
        <StepButton sign="+" label={`${label}, more`} onPress={() => onChange(value + step)} />
      </View>
    </View>
  );
}
