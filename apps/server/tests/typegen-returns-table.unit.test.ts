import { describe, expect, it } from 'vitest';
import { buildTypegenCatalog, type FunctionArgRow, type FunctionRow } from '../services/admin/typegen/catalog';
import { renderTypescript } from '../services/admin/typegen/render';
import type { CatalogSnapshot } from '../services/rest-api/catalog';

// `returns table (kind text, id uuid)` declares its return type as `record`,
// and the emitter typed it `Record<string, unknown>[]`, so every `rpc()` caller
// cast. The columns are the function's mode-`t` arguments.

const emptySnapshot = {
  tablesIn: () => [],
  enums: [],
  compositeTypes: [],
  enum: () => null,
  table: () => null,
} as unknown as CatalogSnapshot;

const fnRow = (oid: number, name: string, overrides: Partial<FunctionRow> = {}): FunctionRow => ({
  oid,
  name,
  returns_set: true,
  n_defaults: 0,
  return_pg_type: 'record',
  return_type_kind: 'p',
  return_type_schema: 'pg_catalog',
  return_elem_type: null,
  return_elem_type_kind: null,
  return_elem_type_schema: null,
  return_relation: null,
  ...overrides,
});

const arg = (oid: number, position: number, name: string, mode: string, pgType: string): FunctionArgRow => ({
  oid,
  position,
  name,
  mode,
  pg_type: pgType,
  type_kind: 'b',
  type_schema: 'pg_catalog',
  elem_type: null,
  elem_type_kind: null,
  elem_type_schema: null,
});

describe('typegen: functions returning a table', () => {
  const catalog = buildTypegenCatalog(
    emptySnapshot,
    [fnRow(1, 'calendar_items'), fnRow(2, 'pair', { returns_set: false }), fnRow(3, 'anything')],
    [
      arg(1, 1, 'since', 'i', 'date'),
      arg(1, 2, 'kind', 't', 'text'),
      arg(1, 3, 'id', 't', 'uuid'),
      arg(1, 4, 'starts_on', 't', 'date'),
      arg(2, 1, 'a', 'o', 'int4'),
      arg(2, 2, 'b', 'o', 'text'),
    ],
    'public',
  );
  const types = renderTypescript(catalog);

  it('types the rows from the RETURNS TABLE columns, and keeps them out of Args', () => {
    expect(types).toContain('Args: { since: string }');
    expect(types).toContain('Returns: { kind: string; id: string; starts_on: string }[]');
  });

  it('types a multi-OUT function the same way, without the set wrapper', () => {
    expect(types).toContain('Returns: { a: number; b: string }\n');
  });

  it('still says unknown for a bare RETURNS record', () => {
    expect(types).toContain('Returns: Record<string, unknown>[]');
  });
});
