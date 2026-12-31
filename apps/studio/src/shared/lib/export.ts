export function downloadJSON(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  triggerDownload(filename, blob);
}

/** What a spreadsheet would run as a formula. The server's export has the same rule (services/admin/sql-export.ts). */
const FORMULA = /^(?:[=@\t\r]|[+-](?![\d\s.,:()+-]*(?:e[+-]?\d+)?$))/i;

export function toCSV(columns: string[], rows: object[]): string {
  const escape = (v: unknown) => {
    if (v === null || v === undefined) return '';
    let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (FORMULA.test(s)) s = `'${s}`;
    if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = columns.map(escape).join(',');
  const body = rows.map(row => {
    const record = row as Record<string, unknown>;
    return columns.map(column => escape(record[column])).join(',');
  }).join('\n');
  return header + '\n' + body;
}

export function downloadCSV(filename: string, columns: string[], rows: object[]) {
  const blob = new Blob([toCSV(columns, rows)], { type: 'text/csv' });
  triggerDownload(filename, blob);
}

export function triggerDownload(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
