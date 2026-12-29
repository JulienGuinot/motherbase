import type { TableMeta } from '@/features/tables/components/table.types';

// Where each part of a table lives outside the table editor. Project-relative
// paths: callers wrap them in `projectPath`.

/** Database > Tables > the table: its columns. */
export const tableDefinitionPath = (table: Pick<TableMeta, 'model'>) =>
  `/database/tables/${encodeURIComponent(table.model)}`;

/** Authentication > Policies, opened on the table. */
export const policiesPath = (table: Pick<TableMeta, 'dbName'>) =>
  `/auth/policies?table=${encodeURIComponent(table.dbName)}`;

/** Database > Indexes, filtered to the table. */
export const indexesPath = (table: Pick<TableMeta, 'dbName'>) =>
  `/database/indexes?table=${encodeURIComponent(table.dbName)}`;
