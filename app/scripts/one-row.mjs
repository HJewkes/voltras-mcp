// The rule for a phone: a set of buttons is one row. Choices that do not fit in one row are a list
// row that opens a sheet. `photograph.mjs` opens every page here on two phone widths and fails on a
// set that takes more rows, runs off the screen or cuts a word.

export const PHONE_WIDTHS = [375, 390];
const HEIGHT = 812;
const AT_ONCE = 4;
const PATIENCE_MS = 10_000;

const press = (name) => async (page) => {
  await page.getByRole('button', { name }).first().click();
  // A sheet slides in.
  await page.waitForTimeout(400);
};
const startBlock = { gear: null, avoid: null, attachments: {} };

/** Every page of the app, and the sheets that hold choices. `block`: answers to start from. */
export const PAGES = [
  { path: 'today' },
  { path: 'today', name: 'today, a lift', steps: [press('Cable Row')] },
  { path: 'workout' },
  { path: 'program' },
  { path: 'program/block/b9' },
  { path: 'program/block/b9/week/b9-w3' },
  { path: 'program/workout/d-2027-01-19' },
  { path: 'plan-choice', question: 'two' },
  { path: 'plan-choice', question: 'three' },
  { path: 'build' },
  { path: 'build', name: 'build, nothing answered', block: startBlock },
  { path: 'build', name: 'build, 7 days and 3 weeks', block: { days: 7, weeks: 3 } },
  { path: 'build', name: 'build, what comes first', steps: [press(/^What comes first/)] },
  { path: 'build', name: 'build, free weights', steps: [press(/^Free weights/)] },
  { path: 'build', name: 'build, what else', steps: [press(/^What else do you have/)] },
  { path: 'build', name: 'build, leave out', steps: [press(/^Any movement to leave out/)] },
  { path: 'build', name: 'build, the weeks', steps: [press('Make the weeks')] },
  {
    ...{ path: 'build', name: 'build, six weeks', block: { weeks: 6 } },
    steps: [press('Make the weeks')],
  },
  {
    ...{ path: 'build', name: 'build, a lift' },
    steps: [press('Make the weeks'), press('Cable Chest Press')],
  },
  ...['rest', 'missed', 'back', 'end'].flatMap((day) => [
    { path: 'today', name: `today, day ${day}`, day },
    { path: 'program', name: `program, day ${day}`, day },
  ]),
  ...['review', 'review/block', 'review/next'].map((path) => ({ path, day: 'end' })),
  {
    ...{ path: 'review/next', name: 'review/next, what comes first', day: 'end' },
    steps: [press('Change what comes first')],
  },
  { path: 'progress' },
  { path: 'progress/calendar' },
  { path: 'progress/records' },
  { path: 'progress/muscles' },
  { path: 'progress/goals' },
  { path: 'progress/weight' },
  { path: 'progress/lift/chest-press' },
  { path: 'progress/workout/s-2027-01-04' },
  { path: 'sync', name: 'sync, paired', sync: 'paired' },
  { path: 'sync', name: 'sync, unpaired', sync: 'unpaired' },
];

/**
 * Runs in the page. A set is every row container with two or more buttons straight in it, each
 * alone in its own wrapper at most. Answers what is wrong with each.
 */
function readSets() {
  const BUTTON = 'button, [role=button], [role=radio], [role=checkbox], [role=tab]';
  const isSeen = (box) => box.width > 0 && box.height > 0;
  const buttonOf = (child) => {
    if (child.matches(BUTTON)) return child;
    const inside = child.querySelectorAll(BUTTON);
    const isOnlyThat = inside.length === 1 && inside[0].innerText === child.innerText;
    return isOnlyThat ? inside[0] : null;
  };
  const canScroll = (from) => {
    for (let one = from; one !== null; one = one.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(one).overflowX)) return true;
    }
    return false;
  };
  const rowsOf = (boxes) => {
    const bottoms = [];
    for (const { top, bottom } of [...boxes].sort((a, b) => a.top - b.top)) {
      const last = bottoms.at(-1);
      if (last === undefined || top >= last - 1) bottoms.push(bottom);
    }
    return bottoms.length;
  };
  const isCut = (button) =>
    [...button.querySelectorAll('*')].some(
      (part) =>
        part.children.length === 0 &&
        part.textContent !== '' &&
        (part.scrollWidth > button.clientWidth ||
          part.getClientRects()[0]?.left < button.getBoundingClientRect().left),
    );

  const found = [];
  for (const parent of document.querySelectorAll('body *')) {
    const style = getComputedStyle(parent);
    if (!style.display.includes('flex') || !style.flexDirection.startsWith('row')) continue;
    const buttons = [...parent.children]
      .map(buttonOf)
      .filter((one) => one !== null && isSeen(one.getBoundingClientRect()));
    if (buttons.length < 2) continue;
    const boxes = buttons.map((one) => one.getBoundingClientRect());
    const rows = rowsOf(boxes);
    const wrong = [
      rows > 1 && `takes ${rows} rows`,
      !canScroll(parent) &&
        boxes.some(({ left, right }) => left < 0 || right > window.innerWidth) &&
        'runs off the screen',
      parent.getAttribute('role') === 'group' && buttons.some(isCut) && 'cuts a word',
    ].filter(Boolean);
    const words = buttons.map((one) => one.innerText.replace(/\s+/g, ' ') || one.ariaLabel);
    if (wrong.length > 0) found.push(`${wrong.join(', ')}: ${words.join(' | ')}`);
  }
  return [...new Set(found)];
}

const keep = ({ block, sync }) => {
  if (block !== undefined) {
    localStorage.setItem('made-up-answers', JSON.stringify(block));
  }
  if (sync !== undefined) localStorage.setItem('made-up-sync', sync);
};

async function check(browser, url, shot, width) {
  const { path, name = path, question, day, block, sync, steps = [] } = shot;
  const page = await browser.newPage({ viewport: { width, height: HEIGHT } });
  page.setDefaultTimeout(PATIENCE_MS);
  // A page that broke has no sets to find, so it must not pass.
  const broken = [];
  page.on('pageerror', ({ message }) => broken.push(`broke: ${message}`));
  try {
    const answers = block && { format: MADE_UP_FORMAT, given: { block: { ...USUAL, ...block } } };
    await page.addInitScript(keep, { block: answers, sync });
    const asked = Object.entries({ question, day }).filter(([, value]) => value !== undefined);
    const search = new URLSearchParams([['store', 'made-up'], ...asked]);
    await page.goto(`${url}?${search}#/${path}`);
    await page.getByRole('heading').first().waitFor();
    await page.waitForTimeout(300);
    for (const step of steps) await step(page);
    return [...(await page.evaluate(readSets)), ...broken].map(
      (set) => `${name} at ${width} wide ${set}`,
    );
  } catch (error) {
    return [`${name} at ${width} wide could not be checked: ${error.message.split('\n')[0]}`];
  } finally {
    await page.close();
  }
}

/** As `FORMAT` and `DEFAULT_ANSWERS` in src/ui/planner/made-up. */
const MADE_UP_FORMAT = 3;
const USUAL = {
  ...{ goal: 'strength', days: 4, first: ['chest', 'back'], avoid: [], weeks: 5 },
  gear: { units: 2, bar: true, freeWeights: ['dumbbell'] },
  attachments: { ankle_strap: true, handle: true, rope: true, straight_bar: true },
  startsOn: '2027-02-08',
};

/** What is wrong, as `<page> at 375 wide takes 2 rows: Yes | No`. */
export async function checkOneRow(browser, url) {
  const waiting = PHONE_WIDTHS.flatMap((width) => PAGES.map((page) => [page, width]));
  const errors = [];
  const work = async () => {
    for (let next; (next = waiting.shift()) !== undefined; ) {
      errors.push(...(await check(browser, url, ...next)));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return errors.sort();
}
