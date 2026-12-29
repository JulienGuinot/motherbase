'use client';

import { EditorView, tooltips } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { usePreferences } from '@/shared/lib/theme';

/**
 * The surface every code view shares: `--code-bg` behind it and the console's
 * mono face. oneDark paints its own #282c34 and CodeMirror falls back to the
 * browser's `monospace`, so an editor and a highlighted snippet (CodeBlock)
 * read as two different products side by side. The syntax colours stay
 * oneDark's, which CodeBlock's Shiki theme (one-dark-pro) matches.
 */
const codeSurface = EditorView.theme({
  // oneDark sets the same properties on the same selectors, and which of two
  // equal-specificity theme rules wins depends on mount order: !important
  // settles it.
  '&': { backgroundColor: 'var(--code-bg) !important' },
  '.cm-gutters': { backgroundColor: 'var(--code-bg) !important', borderRight: '1px solid var(--border)' },
  // Explicit size: the 13px editors had came from the browser's special-casing
  // of the generic `monospace` family, which a named face does not get.
  '.cm-scroller': { fontFamily: 'var(--font-mono)', fontSize: '13px' },
});

/**
 * Lives in its own module, away from `usePreferences`.
 *
 * It used to sit in `shared/lib/theme`, which the app shell imports on every
 * single route to read the light/dark preference, so `@codemirror/theme-one-dark`
 * and the `@codemirror/state` + `@codemirror/view` graph behind it were pulled
 * into the shared chunk and downloaded by someone who only ever opened the
 * Projects list. Nothing but a CodeMirror instance needs this, and every
 * CodeMirror instance already imports the editor itself.
 */
export function useCodeMirrorTheme(): Extension {
  const { resolvedTheme } = usePreferences();
  return resolvedTheme === 'dark' ? [oneDark, codeSurface] : codeSurface;
}

/**
 * Renders completion popups and hover tooltips on <body> instead of inside the
 * editor.
 *
 * Every editor here sits in a fixed-height box inside a pane with
 * `overflow: hidden`, under a `.rise` animation whose `both` fill-mode leaves a
 * transform on the ancestor. That transform makes CodeMirror fall back from
 * fixed to absolute positioning, and the panes then clip the popup: type far
 * enough down a long query and the autocomplete list is cut off by the bottom
 * of the editor. A body-level parent is outside every one of those clips.
 */
export const overlayTooltips: Extension = tooltips({
  parent: typeof document === 'undefined' ? undefined : document.body,
});
