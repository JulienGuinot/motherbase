import { types } from 'pg';

// The array OIDs are missing from pg's `TypeId` enum, though the parser table
// is keyed by any OID.
type Oid = Parameters<typeof types.setTypeParser>[0];

/**
 * node-postgres turns `date` and `timestamp without time zone` into a JS
 * `Date` in the server's local zone, and the REST API then sent that out as a
 * UTC instant. A `date` of `2026-11-02` became `"2026-11-02T00:00:00.000Z"`,
 * or `"2026-11-01T23:00:00.000Z"` on a server whose `TZ` is Europe/Paris: the
 * wrong day. Neither type has a zone, so there is no instant to convert.
 *
 * PostgREST, whose API this one mirrors, returns them as Postgres renders them
 * in JSON: `"2026-11-02"` and `"2026-11-02T10:00:00"`. Same here. `time` and
 * `timetz` are already left as text by node-postgres; `timestamptz` is a real
 * instant and keeps its `Date`.
 */
export const DATE_OID = 1082 as Oid;
export const DATE_ARRAY_OID = 1182 as Oid;
export const TIMESTAMP_OID = 1114 as Oid;
export const TIMESTAMP_ARRAY_OID = 1115 as Oid;
const TEXT_ARRAY_OID = 1009 as Oid;

/** `2026-11-02 10:00:00` → `2026-11-02T10:00:00`, the shape `to_json` gives. */
export function parseTimestamp(value: string): string {
  return value.replace(' ', 'T');
}

export function installTemporalParsers(): void {
  const parseTextArray = types.getTypeParser(TEXT_ARRAY_OID) as (value: string) => (string | null)[];
  types.setTypeParser(DATE_OID, (value: string) => value);
  types.setTypeParser(DATE_ARRAY_OID, parseTextArray);
  types.setTypeParser(TIMESTAMP_OID, parseTimestamp);
  types.setTypeParser(TIMESTAMP_ARRAY_OID, (value: string) =>
    parseTextArray(value).map(item => (item === null ? null : parseTimestamp(item))),
  );
}
