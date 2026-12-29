import { types } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  DATE_ARRAY_OID,
  DATE_OID,
  installTemporalParsers,
  TIMESTAMP_ARRAY_OID,
  TIMESTAMP_OID,
} from '../lib/pg-temporal';

describe('installTemporalParsers', () => {
  installTemporalParsers();
  const parse = (oid: number, value: string) => (types.getTypeParser(oid) as (v: string) => unknown)(value);

  it('keeps a date as its calendar string, whatever the server zone', () => {
    expect(parse(DATE_OID, '2026-11-02')).toBe('2026-11-02');
    expect(parse(DATE_OID, 'infinity')).toBe('infinity');
  });

  it('renders a timestamp without time zone the way to_json does', () => {
    expect(parse(TIMESTAMP_OID, '2026-11-02 10:00:00')).toBe('2026-11-02T10:00:00');
    expect(parse(TIMESTAMP_OID, '2026-11-02 10:00:00.123456')).toBe('2026-11-02T10:00:00.123456');
  });

  it('applies the same rule inside arrays', () => {
    expect(parse(DATE_ARRAY_OID, '{2026-11-02,NULL}')).toEqual(['2026-11-02', null]);
    expect(parse(TIMESTAMP_ARRAY_OID, '{"2026-11-02 10:00:00"}')).toEqual(['2026-11-02T10:00:00']);
  });

  it('leaves timestamptz as an instant', () => {
    expect(parse(1184, '2026-11-02 10:00:00+00')).toBeInstanceOf(Date);
  });
});
