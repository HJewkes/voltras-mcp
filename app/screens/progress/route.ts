// Which Progress page a link opens, and the one a phone goes back to.

export const PARTS = ['calendar', 'records', 'muscles', 'goals', 'bodyweight'] as const;
export type Part = (typeof PARTS)[number];

export type Page =
  | { readonly kind: 'home' }
  | { readonly kind: 'part'; readonly part: Part }
  | { readonly kind: 'lift'; readonly exerciseId: string }
  | { readonly kind: 'workout'; readonly sessionId: string };

const HOME = '/progress';
const isPart = (word: string): word is Part => PARTS.some((part) => part === word);

/** A link that cannot be read opens the first page, never an error. */
export function pageOf(path: string): Page {
  const [place, kind = '', id = ''] = path.split('/').filter((word) => word !== '');
  if (place !== 'progress') return { kind: 'home' };
  if (isPart(kind)) return { kind: 'part', part: kind };
  const name = decoded(id);
  if (kind === 'lift' && name !== '') return { kind: 'lift', exerciseId: name };
  if (kind === 'workout' && name !== '') return { kind: 'workout', sessionId: name };
  return { kind: 'home' };
}

function decoded(word: string): string {
  try {
    return decodeURIComponent(word);
  } catch {
    return '';
  }
}

export function pathOf(page: Page): string {
  switch (page.kind) {
    case 'home':
      return HOME;
    case 'part':
      return `${HOME}/${page.part}`;
    case 'lift':
      return `${HOME}/lift/${encodeURIComponent(page.exerciseId)}`;
    case 'workout':
      return `${HOME}/workout/${encodeURIComponent(page.sessionId)}`;
  }
}

/** The row to mark in the list an iPad keeps beside the page. */
export function partOf(page: Page): Part {
  if (page.kind === 'part') return page.part;
  return page.kind === 'lift' ? 'records' : 'calendar';
}

/** One step up on a phone. `null`: this is the first page. */
export function backFrom(page: Page): Page | null {
  if (page.kind === 'home') return null;
  return page.kind === 'part' ? { kind: 'home' } : { kind: 'part', part: partOf(page) };
}
