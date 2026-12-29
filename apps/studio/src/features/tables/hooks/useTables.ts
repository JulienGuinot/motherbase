import { useQuery } from '@tanstack/react-query';
import { keepPreviousFor } from '@/shared/lib/query';
import { tablesApi } from '@/features/tables/api/tables.api';
import type { TableMeta } from '@/features/tables/components/table.types';
import { serializeFilters, type RowFilter } from '@/features/tables/lib/filters';

export function useTables() {
  return useQuery({
    queryKey: ['tables'],
    queryFn: tablesApi.tables,
  });
}

export function useTableRows(args: {
  active: string | undefined;
  page: number;
  pageSize: number;
  sort: string | null;
  order: 'asc' | 'desc';
  filters: RowFilter[];
}) {
  const { active, page, pageSize, sort, order, filters } = args;
  const filterParam = serializeFilters(filters);
  return useQuery({
    // Hold the current page of rows while a *new page, sort or filter of the
    // same table* loads, so paging does not blink through an empty grid, and
    // never across a table change: the headers come from table metadata, which
    // switches on click while the rows are still the previous table's. See
    // `shared/lib/query`, which this case is the reason for.
    placeholderData: keepPreviousFor(active),
    queryKey: ['rows', active, page, pageSize, sort, order, filterParam],
    enabled: Boolean(active),
    queryFn: () => {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
      if (sort) {
        params.set('sort', sort);
        params.set('order', order);
      }
      if (filterParam) params.set('filters', filterParam);
      return tablesApi.rows(active!, params);
    },
  });
}

export function useTableSchema(schema: string, meta: TableMeta | undefined) {
  return useQuery({
    queryKey: ['schema', schema, meta?.dbName],
    enabled: Boolean(meta?.dbName),
    queryFn: async () => {
      const all = await tablesApi.schemaTables(schema);
      return all.find(t => t.name === meta?.dbName) ?? null;
    },
    staleTime: 10_000,
  });
}

export function useSchemaGraph(schema: string) {
  return useQuery({
    queryKey: ['schema-graph', schema],
    // The foreign keys, so a referencing cell in the grid links to its row.
    queryFn: () => tablesApi.graph(schema),
    staleTime: 30_000,
  });
}
