'use client';

import dynamic from 'next/dynamic';
import { WorkbenchShell } from '@/shared/ui/PageHeader';
import { useContextMenu } from '@/shared/hooks/useContextMenu';
import { useSchema } from '@/shared/lib/schema';
import { useFunctions } from '@/features/database/hooks/useFunctions';
import { useFunctionEditor } from '@/features/database/hooks/useFunctionEditor';
import { FunctionContextMenu } from '@/features/database/components/FunctionContextMenu';
import { EditorLoading } from '@/shared/ui/EditorLoading';
import { FunctionSidebar } from '@/features/database/components/FunctionSidebar';
import type { FnInfo } from '@/features/database/types';


// CodeMirror is about a third of this page's JavaScript, for a pane that is not open yet.
const FunctionEditorPane = dynamic(
  () => import('@/features/database/components/FunctionEditorPane').then(m => m.FunctionEditorPane),
  { ssr: false, loading: EditorLoading },
);

export default function Functions() {
  const menu = useContextMenu<FnInfo>();
  const { schema } = useSchema();
  const functionsQuery = useFunctions(schema);
  const editor = useFunctionEditor();

  return (
    <WorkbenchShell>
      <FunctionSidebar
        functions={functionsQuery.data ?? []}
        isLoading={functionsQuery.isLoading}
        selected={editor.isNew ? null : editor.selected}
        onSelect={editor.open}
        onNew={editor.startNew}
        onContextMenu={menu.onContextMenu}
      />

      {!editor.selected && !editor.isNew ? (
        <div className="flex min-h-[420px] flex-1 items-center justify-center md:min-h-0" style={{ color: 'var(--text-mute)' }}>
          <span className="text-[13px]">Select a SQL function or create a new one</span>
        </div>
      ) : (
        <FunctionEditorPane
          selected={editor.selected}
          isNew={editor.isNew}
          code={editor.code}
          onChange={editor.setCode}
          onSave={editor.save}
          saving={editor.saving}
          onDrop={editor.confirmDrop}
          dropping={editor.dropping}
        />
      )}

      {menu.menu && (
        <FunctionContextMenu
          x={menu.menu.x}
          y={menu.menu.y}
          fn={menu.menu.data}
          onClose={menu.close}
          onOpen={editor.open}
          onDrop={editor.confirmDrop}
        />
      )}
    </WorkbenchShell>
  );
}
