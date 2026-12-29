'use client';

import RowDrawer from '@/shared/ui/RowDrawer';
import { WorkbenchShell } from '@/shared/ui/PageHeader';
import { useContextMenu } from '@/shared/hooks/useContextMenu';
import { useTableEditor } from '@/features/tables/hooks/useTableEditor';
import NewTableModal from '@/features/tables/components/NewTableModal';
import { TableContextMenus } from '@/features/tables/components/TableContextMenus';
import { TableDataPanel } from '@/features/tables/components/TableDataPanel';
import { TableSidebar } from '@/features/tables/components/TableSidebar';
import type { TableMeta } from '@/features/tables/components/table.types';

export default function Tables() {
  const editor = useTableEditor();
  const rowMenu = useContextMenu<Record<string, unknown>>();
  const tableMenu = useContextMenu<TableMeta>();

  return (
    <WorkbenchShell>
      <TableSidebar
        tables={editor.tables}
        activeModel={editor.active}
        search={editor.tableSearch}
        loading={editor.tablesLoading}
        readOnly={editor.readOnly}
        onSearchChange={editor.setTableSearch}
        onCreateTable={() => editor.setNewTableOpen(true)}
        onSelectTable={table => editor.openTable(table.model, true)}
        onTableContextMenu={tableMenu.onContextMenu}
      />

      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <TableDataPanel
          activeModel={editor.active}
          meta={editor.meta}
          columns={editor.columns}
          rows={editor.rows}
          total={editor.total}
          totalEstimated={editor.totalEstimated}
          loading={editor.rowsLoading}
          loaded={editor.rowsLoaded}
          readOnly={editor.readOnly}
          search={editor.search}
          filters={editor.filters}
          sort={editor.sort}
          order={editor.order}
          page={editor.page}
          pageSize={editor.pageSize}
          totalPages={editor.totalPages}
          foreignTableByColumn={editor.foreignTableByColumn}
          modelByTable={editor.modelByTable}
          onSearchChange={editor.setSearch}
          onFiltersChange={editor.setFilters}
          onSort={editor.toggleSort}
          onClearSort={editor.clearSort}
          onRefresh={editor.refreshRows}
          onOpenSql={editor.openSqlForActive}
          onNewRow={() => editor.setEditing({ row: null })}
          onOpenColumns={() => editor.meta && editor.openColumns(editor.meta)}
          onOpenPolicies={() => editor.meta && editor.openPolicies(editor.meta)}
          onOpenForeignTable={editor.openTable}
          onRowClick={row => editor.setEditing({ row })}
          onRowContextMenu={rowMenu.onContextMenu}
          onPageChange={editor.setPage}
          onPageSizeChange={editor.setPageSize}
          selected={editor.selected}
          bulkDeleting={editor.bulkDeleting}
          onToggleSelected={editor.toggleSelected}
          onToggleSelectAll={editor.toggleSelectAll}
          onClearSelection={editor.clearSelection}
          onDeleteSelected={editor.deleteSelected}
          onUpdateCell={editor.updateCell}
        />
      </section>

      {editor.newTableOpen && (
        <NewTableModal
          onClose={() => editor.setNewTableOpen(false)}
          onCreated={name => {
            editor.setNewTableOpen(false);
            editor.openTable(name);
          }}
        />
      )}

      {editor.editing && editor.meta && (
        <RowDrawer
          key={`${editor.meta.model}:${String(editor.editing.row?.[editor.meta.primaryKey] ?? 'new')}`}
          fields={editor.meta.fields}
          primaryKey={editor.meta.primaryKey}
          row={editor.editing.row}
          saving={editor.saving}
          onClose={() => editor.setEditing(null)}
          onSave={editor.saveRow}
          onDelete={editor.editing.row ? editor.deleteEditingRow : undefined}
          references={editor.foreignTableByColumn}
        />
      )}

      <TableContextMenus
        rowMenu={rowMenu.menu}
        tableMenu={tableMenu.menu}
        meta={editor.meta}
        readOnly={editor.readOnly}
        onCloseRowMenu={rowMenu.close}
        onCloseTableMenu={tableMenu.close}
        onEditRow={row => editor.setEditing({ row })}
        onDeleteRow={editor.deleteRow}
        onOpenTable={table => editor.openTable(table.model)}
        onOpenTableSql={editor.openSqlForTable}
        onOpenColumns={editor.openColumns}
        onOpenPolicies={editor.openPolicies}
        onDeleteTable={editor.dropTable}
        onCopied={editor.notify}
      />
    </WorkbenchShell>
  );
}
