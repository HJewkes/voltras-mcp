// A workout's name in the width of a cell. The full name stays wherever the workout is opened, and
// in what a screen reader says.

/** For a word or two that no cell has room for. */
const SHORT: Readonly<Record<string, string>> = {
  'whole body': 'Full',
  'full body': 'Full',
  'upper body': 'Upper',
  'lower body': 'Lower',
  'upper back': 'Back',
  'front delts': 'Delts',
  'side delts': 'Delts',
  'rear delts': 'Delts',
  shoulders: 'Delts',
  hamstrings: 'Hams',
  triceps: 'Arms',
  biceps: 'Arms',
  forearms: 'Arms',
  obliques: 'Core',
};
/** Letters that fit on a cell of five, and on a day of seven. */
const MOST_LETTERS = 6;
const OTHER = 'Day';

/** `Whole body 1 · Strength` is `Whole body` and `1`. */
function partsOf(name: string): { words: string; mark: string } {
  const plain = name.split(/ · | \(/)[0]!.trim();
  const [, words, mark] = /^(.*\S) (\d+|[A-Z])$/.exec(plain) ?? [];
  return { words: words ?? plain, mark: mark ?? '' };
}

/** One short word, and always a whole one: `Full` for `Whole body 1`. */
export function shortWord(name: string): string {
  const words = partsOf(name).words.toLowerCase().split(/\s+/);
  const known = SHORT[words.slice(0, 2).join(' ')] ?? SHORT[words[0]!];
  if (known !== undefined) return known;
  const first = partsOf(name).words.split(/\s+/)[0]!;
  return first !== '' && first.length <= MOST_LETTERS ? first : OTHER;
}

/** A week's workouts, each told from the others: `Full 1`, `Upper A`, and `Push` where it is alone. */
export function shortNames(names: readonly string[]): string[] {
  const words = names.map(shortWord);
  const marked = names.map((name, at) => `${words[at]} ${partsOf(name).mark}`.trim());
  return names.map((_, at) => {
    const word = words[at]!;
    if (word === OTHER) return `${OTHER} ${at + 1}`;
    const alike = marked.filter((_name, i) => words[i] === word);
    if (new Set(alike).size === alike.length) return marked[at]!;
    return `${word} ${words.slice(0, at + 1).filter((one) => one === word).length}`;
  });
}
