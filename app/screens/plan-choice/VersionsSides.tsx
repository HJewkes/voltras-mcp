import { Changes } from '../../../src/ui/plan-choice/Changes';
import { SideCard, Sides } from '../../../src/ui/plan-choice/SideCard';
import type { PlanVersion, VersionsQuestion } from '../../../src/ui/plan-choice/types';
import { arrivalText, deviceName } from '../../../src/ui/plan-choice/words';
import { Words } from '../../../src/ui/planner/parts/Words';

const KEEP_BOTH =
  'Keep both: you train the one you pick, and the other goes to your archived programs.';
const KEEP_ALL =
  'Keep all: you train the one you pick, and the others go to your archived programs.';

interface VersionsSidesProps {
  question: VersionsQuestion;
  picked: string | null;
  onPick: (versionId: string) => void;
}

export function VersionsSides({ question, picked, onPick }: VersionsSidesProps) {
  const { versions, comparisons } = question;
  const nameOf = (versionId: string): string => {
    const version = versions.find((one) => one.versionId === versionId)!;
    return fullName(version, versions);
  };
  return (
    <>
      <Sides label="Versions of your plan">
        {versions.map((version) => (
          <SideCard
            key={version.versionId}
            title={deviceName(version.from)}
            sub={arrivalText(version, versions)}
            isPicked={picked === version.versionId}
            onPick={() => onPick(version.versionId)}
          />
        ))}
      </Sides>
      <Words isDim size={15}>
        {versions.length === 2 ? KEEP_BOTH : KEEP_ALL}
      </Words>
      {comparisons.map(({ first, second, groups }) => (
        <Changes
          key={second}
          groups={groups}
          {...(comparisons.length > 1 && { heads: [nameOf(first), nameOf(second)] as const })}
        />
      ))}
    </>
  );
}

/** With the day too, when two versions came from one device. */
function fullName(version: PlanVersion, all: readonly PlanVersion[]): string {
  const name = deviceName(version.from);
  const isOnly = all.filter(({ from }) => deviceName(from) === name).length === 1;
  return isOnly ? name : `${name}, ${arrivalText(version, all)}`;
}
