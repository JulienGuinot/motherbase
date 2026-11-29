'use client';

import { useSyncExternalStore } from 'react';

/** The label of the primary shortcut modifier on a platform: ⌘ on Apple, Ctrl elsewhere. */
export function modKeyLabel(platform: string): string {
  return /Mac|iPhone|iPad|iPod/i.test(platform) ? '⌘' : 'Ctrl';
}

const noop = () => () => {};

/**
 * The modifier label for this browser. The server snapshot is ⌘ so the
 * pre-rendered HTML is stable; React swaps in the real value after hydration.
 */
export function useModKey(): string {
  return useSyncExternalStore(noop, () => modKeyLabel(navigator.platform), () => '⌘');
}
