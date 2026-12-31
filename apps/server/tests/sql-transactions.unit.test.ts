import { describe, expect, it } from 'vitest';
import { TransactionScanner } from '../services/admin/sql-transactions';

// Fed whole and byte by byte: a dump arrives in pieces cut anywhere.
function hasTransaction(sql: string): boolean {
  const answers = [sql.length || 1, 1].map(size => {
    const scanner = new TransactionScanner();
    const bytes = Buffer.from(sql);
    for (let i = 0; i < bytes.length; i += size) scanner.feed(bytes.subarray(i, i + size));
    return scanner.end();
  });
  expect(answers[0]).toBe(answers[1]);
  return answers[0];
}

describe('TransactionScanner', () => {
  it.each([
    'BEGIN; SELECT 1; COMMIT;',
    'INSERT INTO t VALUES (1); COMMIT;',
    'SELECT 1; end;',
    'COMMIT AND CHAIN;',
    'COMMIT\n;',
    '/* x */ COMMIT;',
    '/* a /* nested */ b */ ROLLBACK;',
    '-- note\nSTART TRANSACTION;',
    "PREPARE TRANSACTION 'x';",
    'SELECT 1; COMMIT',
    'SELECT 1; COMMIT -- no final newline',
    "SELECT 'it''s'; ABORT;",
    "SELECT E'\\'; still text'; COMMIT;",
    "SELECT '\\'; COMMIT;",
    'COPY t (a) FROM stdin;\nBEGIN;\n\\.\nCOMMIT;',
    'CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT CASE WHEN true THEN 1 END; END; COMMIT;',
    'SELECT $1; COMMIT;',
    'SELECT 4 /2; COMMIT;',
  ])('finds the one in %j', sql => {
    expect(hasTransaction(sql)).toBe(true);
  });

  it.each([
    '',
    'CREATE PROCEDURE p() LANGUAGE plpgsql AS $$\nBEGIN\n  COMMIT;\nEND;\n$$;',
    'CREATE FUNCTION f() RETURNS int AS $_$ SELECT $$COMMIT;$$; COMMIT; $_$ LANGUAGE sql;',
    'CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT 1; END;',
    'CREATE OR REPLACE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT CASE WHEN true THEN 1 END; END;',
    'COPY public.t (a) FROM stdin;\nCOMMIT;\n; COMMIT;\n\\.\nSELECT 1;',
    'COPY t FROM stdin;\n\\.\n',
    "SELECT '; COMMIT;';",
    'SELECT "; COMMIT;";',
    '-- ; COMMIT;\nSELECT 1;',
    'SELECT 1 -- COMMIT',
    '/* ; COMMIT; */ SELECT 1;',
    'SAVEPOINT a; ROLLBACK TO a; ROLLBACK WORK TO SAVEPOINT a;',
    'CREATE TABLE "begin" (a int); SELECT 1 AS commit;',
    '\\restrict abc\nSELECT 1;',
  ])('is not fooled by %j', sql => {
    expect(hasTransaction(sql)).toBe(false);
  });
});
