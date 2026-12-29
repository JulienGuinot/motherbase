'use strict';

// SECURITY DEFINER functions a migration creates. The REST API refuses to call
// one over /rest/v1/rpc/ unless it is named in the `api.rest` settings group
// (`rpcSecurityDefiner`): it runs as its owner and bypasses the caller's RLS.
// That default is right, but it used to surface only as a 403 in production
// after `db push` applied the migration without a word. `db push` now names
// them before and after applying.
//
// This is a scanner, not a SQL parser: it finds `CREATE [OR REPLACE] FUNCTION`
// and `ALTER FUNCTION` statements, reads each up to its terminating `;` while
// skipping quoted text and dollar-quoted bodies, and looks for the
// `SECURITY DEFINER` clause outside them. Only functions REST can reach are
// reported: the `public` schema, or no schema.

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`;
const STATEMENT = new RegExp(
  String.raw`\b(?:create\s+(?:or\s+replace\s+)?|alter\s+)function\s+(${IDENT}(?:\s*\.\s*${IDENT})?)`,
  'gi',
);

/** `"MyFn"` → `MyFn`; `My_Fn` → `my_fn`, as Postgres stores it. */
function identifier(raw) {
  return raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw.toLowerCase();
}

/** `public.fn` / `fn` → `fn`; another schema → null. */
function exposedName(qualified) {
  const parts = qualified.match(new RegExp(IDENT, 'g')).map(identifier);
  if (parts.length === 2 && parts[0] !== 'public') return null;
  return parts[parts.length - 1];
}

/** Comments become spaces, so offsets and word boundaries survive. */
function stripComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, match => ' '.repeat(match.length))
    .replace(/--[^\n]*/g, match => ' '.repeat(match.length));
}

/**
 * The statement starting at `from`, up to its `;`, with quoted strings and
 * dollar-quoted bodies blanked: what is left is the statement's own clauses.
 */
function clausesFrom(sql, from) {
  let out = '';
  let i = from;
  while (i < sql.length && sql[i] !== ';') {
    const dollar = sql[i] === '$' ? /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(i)) : null;
    if (dollar) {
      const end = sql.indexOf(dollar[0], i + dollar[0].length);
      i = end === -1 ? sql.length : end + dollar[0].length;
      out += ' ';
    } else if (sql[i] === "'") {
      i++;
      while (i < sql.length && !(sql[i] === "'" && sql[i + 1] !== "'")) i += sql[i] === "'" ? 2 : 1;
      i++;
      out += ' ';
    } else {
      out += sql[i++];
    }
  }
  return out;
}

/** Names of the REST-reachable SECURITY DEFINER functions this SQL creates or alters into one. */
function securityDefinerFunctions(sql) {
  const text = stripComments(sql);
  const names = new Set();
  for (const match of text.matchAll(STATEMENT)) {
    const name = exposedName(match[1]);
    if (name && /\bsecurity\s+definer\b/i.test(clausesFrom(text, match.index))) names.add(name);
  }
  return [...names];
}

module.exports = { securityDefinerFunctions };
