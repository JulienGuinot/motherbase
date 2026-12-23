// The pure half of the page save bar (shared/ui/SaveBar.tsx): which editors
// count as changed, and what one press of Save did across all of them.

/** One editor on screen with something the operator can save or discard. */
export interface SaveEntry {
  id: string;
  /** Shown when this editor's save fails, e.g. "CORS". */
  label: string;
  dirty: boolean;
  /** Changed but not savable as typed (invalid JSON, a value out of range). */
  invalid: boolean;
  save: () => Promise<void>;
  cancel: () => void;
}

export interface SaveOutcome {
  saved: string[];
  failed: { id: string; label: string; error: unknown }[];
}

export function dirtyEntries(entries: Iterable<SaveEntry>): SaveEntry[] {
  return [...entries].filter(entry => entry.dirty);
}

/**
 * Saves every changed editor, each through its own request. One failing does
 * not stop the others: what landed stays landed, and the editors that failed
 * keep their values so nothing typed is lost.
 */
export async function saveAll(entries: SaveEntry[]): Promise<SaveOutcome> {
  const results = await Promise.allSettled(entries.map(entry => entry.save()));
  const outcome: SaveOutcome = { saved: [], failed: [] };
  results.forEach((result, i) => {
    const { id, label } = entries[i];
    if (result.status === 'fulfilled') outcome.saved.push(id);
    else outcome.failed.push({ id, label, error: result.reason });
  });
  return outcome;
}

/** The toast for one press of Save. Names what failed, since that is what needs fixing. */
export function describeOutcome(outcome: SaveOutcome): { kind: 'success' | 'error'; title: string; message?: string } {
  if (!outcome.failed.length) return { kind: 'success', title: 'Changes saved' };
  const names = outcome.failed.map(f => f.label).join(', ');
  return {
    kind: 'error',
    title: outcome.saved.length ? `Saved ${outcome.saved.length}, ${outcome.failed.length} failed` : 'Save failed',
    message: `Not saved: ${names}. The error is shown on each.`,
  };
}

/**
 * Whether a click on this anchor leaves the page through the app's own
 * navigation, which would unmount the editors and drop what they hold. New
 * tabs, downloads, other origins and same-page hashes keep the page alive.
 */
export function leavesPage(
  anchor: { href: string; target: string; hasAttribute: (name: string) => boolean },
  event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean },
  current: { origin: string; pathname: string; search: string },
): boolean {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if ((anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return false;
  let url: URL;
  try {
    url = new URL(anchor.href);
  } catch {
    return false;
  }
  if (url.origin !== current.origin) return false;
  return url.pathname !== current.pathname || url.search !== current.search;
}
