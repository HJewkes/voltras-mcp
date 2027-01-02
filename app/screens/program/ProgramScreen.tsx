import type { ProgramRoute } from '../../src/frame/routes';
import { useFrameSize } from '../../src/frame/sizes';
import { IpadProgram } from './IpadProgram';
import { PhoneProgram } from './PhoneProgram';

/** The plan, from the year down to one workout. */
export function ProgramScreen({ route }: { route: ProgramRoute }) {
  return useFrameSize() === 'phone' ? (
    <PhoneProgram route={route} />
  ) : (
    <IpadProgram route={route} />
  );
}
