import { describe, expect, it } from 'vitest';
import { bindableValue } from '../services/rest-api/write-values';
import { bindNamedArgs } from '../services/rest-api/rpc-args';
import { createParams } from '../services/rest-api/sql-compiler';
import type { CatalogFunction } from '../services/rest-api/catalog';

// node-pg binds a JS array as `{1,2}`: right for int[], refused by jsonb and by
// pgvector's `vector`, which is how an embedding written as an array (the
// supabase-js way) failed.

describe('bindableValue', () => {
  it('sends an array as JSON text unless the target is a Postgres array', () => {
    expect(bindableValue([0.1, 0.2], false)).toBe('[0.1,0.2]');
    expect(bindableValue(['a', { b: 1 }], false)).toBe('["a",{"b":1}]');
    expect(bindableValue([1, 2], true)).toEqual([1, 2]);
    expect(bindableValue('x', false)).toBe('x');
    expect(bindableValue(null, false)).toBeNull();
  });
});

describe('bindNamedArgs', () => {
  const fn = {
    name: 'match_documents',
    args: [
      { name: 'query_embedding', position: 1, mode: 'i', pgType: 'vector', formattedType: 'vector', hasDefault: false },
      { name: 'tags', position: 2, mode: 'i', pgType: '_text', formattedType: 'text[]', hasDefault: false },
      { name: 'filter', position: 3, mode: 'i', pgType: 'jsonb', formattedType: 'jsonb', hasDefault: false },
    ],
  } as unknown as CatalogFunction;

  it('binds a vector argument as JSON, a text[] argument as an array, and an object as json', () => {
    const params = createParams();
    const sql = bindNamedArgs(fn, { query_embedding: [0.5, 1], tags: ['a'], filter: { k: 1 } }, params);
    expect(sql).toBe('"query_embedding" := $1, "tags" := $2, "filter" := $3::jsonb');
    expect(params.values).toEqual(['[0.5,1]', ['a'], '{"k":1}']);
  });
});
