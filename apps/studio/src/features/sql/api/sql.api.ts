import { api } from '@/shared/lib/api';
import { triggerDownload } from '@/shared/lib/export';
import type { SqlResult } from '@/features/sql/types';
import type { SchemaTable } from '@/shared/types/schema';

/** What the results table shows of a longer result. The CSV export has the rest. */
const MAX_ROWS = 1_000;

export const sqlApi = {
  schemaTables: (schema?: string) =>
    api
      .get('/admin/schema/tables', { params: schema ? { schema } : undefined })
      .then(r => r.data.data.tables as SchemaTable[]),
  run: (sql: string) =>
    api.post('/admin/sql', { sql, maxRows: MAX_ROWS }).then(r => r.data.data as SqlResult),
  /** Runs the query again on the server and saves every row. */
  exportAll: async (sql: string) => {
    try {
      const res = await api.post('/admin/sql/export', { sql }, { responseType: 'blob' });
      triggerDownload('query.csv', res.data as Blob);
    } catch (error) {
      throw await withReadableBody(error);
    }
  },
};

/** A refused download carries its JSON explanation as a Blob, which no error helper can read. */
async function withReadableBody(error: unknown): Promise<unknown> {
  const response = (error as { response?: { data?: unknown } })?.response;
  if (response?.data instanceof Blob) {
    response.data = await response.data.text().then(text => JSON.parse(text)).catch(() => undefined);
  }
  return error;
}
