/** Holds the place of an editor pane while its code loads, so the layout does not jump. */
export function EditorLoading() {
  return (
    <div className="flex min-h-[420px] flex-1 p-4 md:min-h-0" role="status" aria-label="Loading the editor">
      <div className="shimmer flex-1 rounded-md" />
    </div>
  );
}
