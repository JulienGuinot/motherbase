'use client';

import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { ListTree, ShieldCheck, ShieldOff, Table } from 'lucide-react';
import { PageHeader, PageShell } from '@/shared/ui/PageHeader';
import { Badge } from '@/shared/ui/Badge';
import { EmptyState } from '@/shared/ui/EmptyState';
import { Skeleton } from '@/shared/ui/Skeleton';
import { getErrorMessage } from '@/shared/lib/errors';
import { projectPath } from '@/shared/lib/project';
import { useToast } from '@/shared/lib/toast';
import { useRouteParam } from '@/shared/hooks/useRouteParam';
import { useTableSchema, useTables } from '@/features/tables/hooks/useTables';
import { useTableDdl } from '@/features/tables/hooks/useTableDdl';
import { SYSTEM_SCHEMAS } from '@/features/tables/lib/table-editor';
import { indexesPath, policiesPath } from '@/features/tables/lib/table-links';
import { TableColumnsPanel } from '@/features/tables/components/TableColumnsPanel';
import { useTableStats } from '@/features/database/hooks/useCatalog';

/**
 * Database > Tables > one table: its definition. The columns are edited here;
 * the rows, indexes and policies each have their own page, linked from the
 * header so the table is never more than one click from any of them.
 */
export default function DatabaseTableDetail() {
  const model = useRouteParam('model');
  const tablesQuery = useTables();
  const meta = tablesQuery.data?.find(table => table.model === model);
  const schema = meta?.schema ?? 'public';
  const schemaQuery = useTableSchema(schema, meta);
  const stats = useTableStats(schema).data?.find(table => table.name === meta?.dbName);
  const qc = useQueryClient();
  const toast = useToast();

  const refresh = () => {
    schemaQuery.refetch();
    for (const key of ['tables', 'rows', 'db-table-stats']) qc.invalidateQueries({ queryKey: [key] });
  };
  const ddl = useTableDdl({
    schema,
    meta,
    refreshSchema: refresh,
    notify: title => toast.push({ kind: 'success', title }),
    fail: title => error => toast.push({ kind: 'error', title, message: getErrorMessage(error) }),
  });

  if (tablesQuery.isLoading) {
    return (
      <PageShell width="wide">
        <Skeleton style={{ height: 28, width: 240 }} />
        <Skeleton style={{ height: 160 }} />
      </PageShell>
    );
  }

  if (!meta) {
    return (
      <PageShell width="wide">
        <EmptyState
          mascot="looking-map"
          title="Table not found"
          description="It may have been renamed or dropped."
          action={<Link href={projectPath('/database/tables')} className="btn">Back to tables</Link>}
        />
      </PageShell>
    );
  }

  return (
    <PageShell width="wide">
      <PageHeader
        title={<span className="mono">{meta.dbName}</span>}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>Columns of {meta.schema}.{meta.dbName}.</span>
            {stats && stats.kind !== 'view' && (
              stats.rlsEnabled
                ? <Badge tone="success"><ShieldCheck size={11} /> RLS enabled</Badge>
                : <Badge tone="warn"><ShieldOff size={11} /> RLS disabled</Badge>
            )}
          </span>
        }
        actions={
          <>
            <Link href={projectPath(indexesPath(meta))} className="btn btn-ghost"><ListTree size={13} /> Indexes</Link>
            <Link href={projectPath(policiesPath(meta))} className="btn btn-ghost"><ShieldCheck size={13} /> Policies</Link>
            <Link href={projectPath(`/tables/${encodeURIComponent(meta.model)}`)} className="btn"><Table size={13} /> View rows</Link>
          </>
        }
      />

      <TableColumnsPanel
        schema={schema}
        tableName={meta.dbName}
        columns={schemaQuery.data?.columns ?? []}
        loading={schemaQuery.isLoading}
        missing={schemaQuery.data === null}
        readOnly={SYSTEM_SCHEMAS.has(schema)}
        fkTargets={(tablesQuery.data ?? []).filter(t => t.schema === schema && t.dbName !== meta.dbName).map(t => t.dbName)}
        onChanged={refresh}
        onDropColumn={ddl.dropColumn}
      />
    </PageShell>
  );
}
