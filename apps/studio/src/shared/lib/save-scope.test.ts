import { describe, expect, it, vi } from 'vitest';
import { describeOutcome, dirtyEntries, leavesPage, saveAll, type SaveEntry } from '@/shared/lib/save-scope';

function entry(id: string, save: () => Promise<void>, dirty = true): SaveEntry {
  return { id, label: id.toUpperCase(), dirty, invalid: false, save, cancel: vi.fn() };
}

describe('saveAll', () => {
  it('keeps what landed when one editor fails, and names the one that did not', async () => {
    const outcome = await saveAll([
      entry('cors', () => Promise.resolve()),
      entry('rules', () => Promise.reject(new Error('Invalid JSON'))),
      entry('limits', () => Promise.resolve()),
    ]);
    expect(outcome.saved).toEqual(['cors', 'limits']);
    expect(outcome.failed.map(f => f.id)).toEqual(['rules']);
    expect(describeOutcome(outcome)).toMatchObject({ kind: 'error', title: 'Saved 2, 1 failed' });
    expect(describeOutcome(outcome).message).toContain('RULES');
  });

  it('reports a clean save as one success', async () => {
    const outcome = await saveAll([entry('cors', () => Promise.resolve())]);
    expect(describeOutcome(outcome)).toEqual({ kind: 'success', title: 'Changes saved' });
  });
});

describe('dirtyEntries', () => {
  it('leaves untouched editors out of the save', () => {
    const save = () => Promise.resolve();
    expect(dirtyEntries([entry('a', save), entry('b', save, false)]).map(e => e.id)).toEqual(['a']);
  });
});

describe('leavesPage', () => {
  const here = { origin: 'http://localhost:5173', pathname: '/studio/p/demo/settings/cors', search: '' };
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  const a = (href: string, target = '', download = false) => ({ href, target, hasAttribute: (n: string) => n === 'download' && download });

  it('guards an in-app link to another page', () => {
    expect(leavesPage(a('http://localhost:5173/studio/p/demo/settings/email'), click, here)).toBe(true);
  });
  it('lets a new tab, a download, another origin or a hash on this page through', () => {
    expect(leavesPage(a('http://localhost:5173/studio/p/demo/settings/email'), { ...click, metaKey: true }, here)).toBe(false);
    expect(leavesPage(a('http://localhost:5173/studio/p/demo/settings/email', '_blank'), click, here)).toBe(false);
    expect(leavesPage(a('http://localhost:5173/x.sql', '', true), click, here)).toBe(false);
    expect(leavesPage(a('https://docs.example.com'), click, here)).toBe(false);
    expect(leavesPage(a('http://localhost:5173/studio/p/demo/settings/cors#top'), click, here)).toBe(false);
  });
});
