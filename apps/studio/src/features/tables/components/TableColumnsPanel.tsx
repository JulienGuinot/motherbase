'use client';

import { useState } from 'react';
import { Edit2, Trash2 } from 'lucide-react';
import { EmptyState } from '@/shared/ui/EmptyState';
import { AddColumnForm } from '@/features/tables/components/AddColumnForm';
import { ColumnEditModal } from '@/features/tables/components/ColumnEditModal';
import type { SchemaTable } from '@/shared/types/schema';

type Column = SchemaTable['columns'][number];

/** A table's columns, with the DDL to add, edit and drop them. */
export function TableColumnsPanel({
  schema,
  tableName,
  columns,
  loading,
  missing,
  readOnly,
  fkTargets,
  onChanged,
  onDropColumn,
}: {
  schema: string;
  tableName: string;
  columns: Column[];
  loading: boolean;
  /** Postgres returned nothing for the table: it was likely dropped. */
  missing: boolean;
  readOnly: boolean;
  /** Sibling tables in the same schema, offered as foreign-key targets. */
  fkTargets: string[];
  onChanged: () => void;
  onDropColumn: (column: Column) => void;
}) {
  const [editing, setEditing] = useState<Column | null>(null);

  if (missing) {
    return <EmptyState title="No schema metadata" description="Postgres returned nothing for this table. It may have been dropped." />;
  }

  return (
    <div className="space-y-4">
      <div className="card overflow-x-auto p-0">
        <table className="console w-full">
          <thead>
            <tr><th>Column</th><th>Type</th><th>Nullable</th><th>Default</th><th style={{ width: 92 }} aria-label="Actions" /></tr>
          </thead>
          <tbody>
            {columns.map(column => (
              <tr key={column.name}>
                <td>
                  <span className="mono text-[12.5px]">{column.name}</span>
                  {column.isPrimaryKey && <span className="chip ml-2" style={{ color: 'var(--accent)', fontSize: 9 }}>PK</span>}
                </td>
                <td><span className="mono text-[11.5px]" style={{ color: 'var(--text-dim)' }}>{column.type}</span></td>
                <td><span className="chip" style={{ color: 'var(--text-dim)' }}>{column.nullable ? 'Yes' : 'No'}</span></td>
                <td><span className="mono text-[11.5px]" style={{ color: 'var(--text-mute)' }}>{column.default ?? '-'}</span></td>
                <td>
                  {!readOnly && (
                    <div className="flex justify-end gap-1">
                      <button onClick={() => setEditing(column)} className="btn btn-ghost" title="Edit column" aria-label={`Edit ${column.name}`}>
                        <Edit2 size={12} />
                      </button>
                      {!column.isPrimaryKey && (
                        <button onClick={() => onDropColumn(column)} className="btn btn-ghost" style={{ color: 'var(--danger)' }} title="Drop column" aria-label={`Drop ${column.name}`}>
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {loading && <div className="shimmer h-8" />}
      </div>

      {!readOnly && <AddColumnForm tableName={tableName} schema={schema} onAdded={onChanged} fkTargets={fkTargets} />}

      {editing && (
        <ColumnEditModal
          tableName={tableName}
          column={editing}
          schema={schema}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
