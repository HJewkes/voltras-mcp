import { Typography } from '@titan-design/react-ui';
import { View } from 'react-native';

export function PracticeScreen() {
  return (
    <View className="flex-1 items-center justify-center gap-3 bg-background-base px-6">
      <Typography variant="h3" align="center">
        Practice build
      </Typography>
      <Typography variant="body1" color="secondary" align="center">
        There is nothing to use here yet. This app cannot connect to a unit.
      </Typography>
    </View>
  );
}
