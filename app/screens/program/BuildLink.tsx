import { Act } from '../../../src/ui/planner/parts/Act';
import { useNavigation } from '../../src/frame/navigation';

export function BuildLink() {
  const { go } = useNavigation();
  return <Act onPress={() => go({ screen: 'build', at: 'questions' })}>Build a block</Act>;
}
