'use client';

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { describeOutcome, dirtyEntries, leavesPage, saveAll, type SaveEntry } from '@/shared/lib/save-scope';
import { useModKey } from '@/shared/lib/mod-key';
import { useToast } from '@/shared/lib/toast';
import { confirmDialog } from '@/shared/ui/ConfirmDialog';

// One save bar for the whole app. Every settings editor on screen registers
// what it holds; the bar appears only while one of them has unsaved changes,
// and Save writes all of them at once. It replaces the "Save changes" footer
// each settings card used to carry, which left a page of untouched cards full
// of disabled buttons and made a page with three groups three separate saves.
//
// Editors that change infrastructure (resource quotas recreate containers, the
// runtime switches restart the API) keep their own button: the cost of those
// is worth a deliberate press of its own.

type Entries = Map<string, SaveEntry>;

interface Store {
  set: (entry: SaveEntry) => void;
  remove: (id: string) => void;
  subscribe: (listener: () => void) => () => void;
  snapshot: () => Entries;
}

function createStore(): Store {
  let entries: Entries = new Map();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach(listener => listener());
  return {
    set(entry) {
      const prev = entries.get(entry.id);
      if (prev && prev.dirty === entry.dirty && prev.invalid === entry.invalid && prev.label === entry.label) {
        // Same state: keep the newest callbacks without re-rendering the bar.
        entries.set(entry.id, entry);
        return;
      }
      entries = new Map(entries).set(entry.id, entry);
      emit();
    },
    remove(id) {
      if (!entries.has(id)) return;
      entries = new Map(entries);
      entries.delete(id);
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => entries,
  };
}

const SaveScopeContext = createContext<Store | null>(null);

/**
 * Registers an editor with the page save bar. Pass the editor's current state
 * on every render; `save` must reject when the write fails, so the bar can
 * report it and leave the editor's values in place.
 */
export function useSaveBarEntry(entry: Omit<SaveEntry, 'id'> & { id?: string }) {
  const store = useContext(SaveScopeContext);
  const fallbackId = useId();
  const id = entry.id ?? fallbackId;
  const { label, dirty, invalid, save, cancel } = entry;

  useEffect(() => {
    store?.set({ id, label, dirty, invalid, save, cancel });
  });
  useEffect(() => () => store?.remove(id), [store, id]);
}

export function SaveScope({ children }: { children: ReactNode }) {
  const [store] = useState(createStore);
  return (
    <SaveScopeContext.Provider value={store}>
      {children}
      <SaveBar store={store} />
    </SaveScopeContext.Provider>
  );
}

function SaveBar({ store }: { store: Store }) {
  const entries = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const dirty = useMemo(() => dirtyEntries(entries.values()), [entries]);
  const invalid = dirty.some(entry => entry.invalid);
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const mod = useModKey();

  const save = useCallback(async () => {
    const pending = dirtyEntries(store.snapshot().values());
    if (!pending.length || saving) return;
    if (pending.some(entry => entry.invalid)) {
      toast.push({ kind: 'error', title: 'Fix the highlighted values before saving' });
      return;
    }
    setSaving(true);
    try {
      toast.push(describeOutcome(await saveAll(pending)));
    } finally {
      setSaving(false);
    }
  }, [store, saving, toast]);

  const cancel = useCallback(() => {
    for (const entry of dirtyEntries(store.snapshot().values())) entry.cancel();
  }, [store]);

  const hasChanges = dirty.length > 0;
  const saveRef = useRef(save);
  const bypass = useRef(false);
  useEffect(() => { saveRef.current = save; });

  useEffect(() => {
    if (!hasChanges) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveRef.current();
      }
    };
    // Closing the tab or reloading: the browser's own prompt is the only one allowed there.
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    // Leaving through an in-app link would unmount the editors and drop what
    // they hold, so it asks first. Captured, to run before next/link's handler.
    const onClick = (e: MouseEvent) => {
      if (bypass.current) return;
      const anchor = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || e.defaultPrevented || !leavesPage(anchor, e, window.location)) return;
      e.preventDefault();
      e.stopPropagation();
      void confirmDialog({
        title: 'Discard unsaved changes?',
        description: 'They have not been saved. Leaving this page drops them.',
        confirmLabel: 'Discard and leave',
        tone: 'danger',
      }).then(confirmed => {
        if (!confirmed) return;
        for (const entry of dirtyEntries(store.snapshot().values())) entry.cancel();
        // Replay the click past this guard, so next/link navigates as it
        // would have (basePath, prefetch, scroll) instead of a hand-built push.
        bypass.current = true;
        try {
          anchor.click();
        } finally {
          bypass.current = false;
        }
      });
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [hasChanges, store]);

  if (!hasChanges) return null;

  const count = dirty.length;
  return (
    <div
      role="region"
      aria-label="Unsaved changes"
      className="pointer-events-none fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex justify-center md:bottom-6"
    >
      <div
        className="card pointer-events-auto flex w-full max-w-[520px] items-center gap-3 py-2 pl-4 pr-2"
        style={{ borderColor: 'var(--border-strong)', boxShadow: '0 8px 24px rgba(0, 0, 0, 0.12)' }}
      >
        <span className="dot shrink-0" style={{ background: 'var(--accent)' }} aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[12px]" style={{ color: 'var(--text-dim)' }}>
          {count === 1 ? `Unsaved changes in ${dirty[0].label}` : `Unsaved changes in ${count} sections`}
        </span>
        <button type="button" className="btn btn-ghost" onClick={cancel} disabled={saving}>Discard</button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void save()}
          disabled={saving || invalid}
          title={invalid ? 'Fix the highlighted values first' : `Save (${mod}S)`}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
