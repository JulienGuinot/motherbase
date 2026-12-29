'use client';

import { useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { getErrorMessage } from '@/shared/lib/errors';
import { useToast } from '@/shared/lib/toast';
import { projectPath } from '@/shared/lib/project';
import { useActiveTable } from '@/features/tables/hooks/useActiveTable';
import { useRowBrowser } from '@/features/tables/hooks/useRowBrowser';
import { useRowWrites } from '@/features/tables/hooks/useRowWrites';
import { useTableDdl } from '@/features/tables/hooks/useTableDdl';
import { useSchemaGraph } from '@/features/tables/hooks/useTables';
import { selectAllSql } from '@/features/tables/lib/table-editor';
import { policiesPath, tableDefinitionPath } from '@/features/tables/lib/table-links';
import type { TableMeta } from '@/features/tables/components/table.types';

/**
 * Everything the table editor browses and writes: the active table, the row
 * query parameters and the row writes.
 *
 * The editor is the rows of one table and nothing else. A table's columns live
 * on Database > Tables, its indexes on Database > Indexes and its policies on
 * Authentication > Policies; the editor links to each rather than repeating
 * them, so every one of those has a single home.
 */
export function useTableEditor() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();

  const [newTableOpen, setNewTableOpen] = useState(false);

  const table = useActiveTable();
  const { schema, meta, active } = table;
  const columns = useMemo(() => meta?.fields?.filter(field => !field.sensitive) ?? [], [meta?.fields]);
  const browser = useRowBrowser(active, columns);
  const graphQuery = useSchemaGraph(schema);

  const notify = (title: string, message?: string) => toast.push({ kind: 'success', title, message });
  const fail = (title: string) => (error: unknown) =>
    toast.push({ kind: 'error', title, message: getErrorMessage(error) });

  const writes = useRowWrites({ meta, rows: browser.rows, notify, fail });

  const ddl = useTableDdl({
    schema,
    meta,
    refreshSchema: () => qc.invalidateQueries({ queryKey: ['tables'] }),
    notify,
    fail,
  });

  /** Column name to referenced table (dbName), for the active table. */
  const foreignTableByColumn = useMemo(() => {
    const map: Record<string, string> = {};
    if (!meta?.dbName) return map;
    for (const edge of graphQuery.data?.edges ?? []) {
      if (edge.fromTable === meta.dbName) map[edge.fromColumn] = edge.toTable;
    }
    return map;
  }, [graphQuery.data, meta]);

  const openTable = (nextModel: string, keepQuery = false) => {
    const query = keepQuery ? searchParams.toString() : '';
    router.push(projectPath(`/tables/${nextModel}${query ? `?${query}` : ''}`));
    browser.reset();
  };

  const openSqlFor = (dbName: string) =>
    router.push(projectPath(`/sql?q=${encodeURIComponent(selectAllSql(dbName))}`));

  return {
    ...table,
    ...browser,
    ...writes,
    dropTable: ddl.dropTable,
    openTable,
    columns,
    foreignTableByColumn,
    newTableOpen,
    setNewTableOpen,
    openSqlForActive: () => openSqlFor(meta!.dbName),
    openSqlForTable: (target: TableMeta) => openSqlFor(target.dbName),
    openPolicies: (target: TableMeta) => router.push(projectPath(policiesPath(target))),
    openColumns: (target: TableMeta) => router.push(projectPath(tableDefinitionPath(target))),
    notify: (title: string) => notify(title),
  };
}
