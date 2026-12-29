/**
 * `@motherbase/client/rest`: the query builder and `rpc()` without the rest of
 * the client.
 *
 * The full client pulls in Better Auth and its plugins (passkey, SSO, API
 * keys), realtime and storage. An edge function or a server job that only
 * reads and writes tables needs none of it, and resolving that npm graph alone
 * took a function past its 128 MB deploy check. This entry imports nothing
 * from `auth/` but its in-memory session store, so it stays a few kilobytes.
 *
 * There is no sign-in here: pass the token to act as. In an edge function,
 * that is the caller's own token, so RLS sees the caller:
 *
 *   const db = createRestClient(url, publishableKey, {
 *     accessToken: req.headers.get('Authorization')?.replace(/^Bearer /i, ''),
 *   });
 *   const { data } = await db.from('notes').select('*');
 */
import { HttpClient } from './http/index.js';
import { SessionStore, memoryStorage } from './auth/session.js';
import { PostgrestQueryBuilder } from './postgrest/query-builder.js';
import { callRpc } from './postgrest/rpc.js';
import type { PostgrestResponse, RpcOptions } from './postgrest/types.js';
import type {
  DefaultSchemaName,
  FunctionArgs,
  FunctionName,
  FunctionReturns,
  GenericDatabase,
  GenericSchema,
  InsertOf,
  RelationName,
  RowOf,
  SchemaOf,
  TypedQuery,
  UpdateOf,
} from './database/types.js';

export interface RestClientOptions {
  /**
   * The session token or access token to send as `Authorization: Bearer`.
   * Omit it to call as anon (with a publishable key) or as `service_role`
   * (with a secret key).
   */
  accessToken?: string;
  /** Extra headers on every request. */
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  /** supabase-js semantic parity, as `createClient(..., { compat: 'supabase' })`. */
  compat?: 'supabase';
}

export class RestClient<
  Database = GenericDatabase,
  SchemaName = DefaultSchemaName<Database>,
  Schema extends GenericSchema = SchemaOf<Database, SchemaName>,
> {
  private readonly http: HttpClient;
  private readonly compat: boolean;

  constructor(url: string, key?: string, options: RestClientOptions = {}) {
    const fetchImpl = options.fetch ?? globalThis.fetch?.bind(globalThis);
    if (!fetchImpl) throw new Error('No fetch implementation found. Pass `fetch` in options for this runtime.');
    const headers: Record<string, string> = { ...options.headers };
    if (key) headers['apikey'] = key;
    if (options.accessToken) headers['Authorization'] = `Bearer ${options.accessToken}`;
    this.compat = options.compat === 'supabase';
    // An empty store: the token rides in `headers`, and with no session there
    // is nothing to refresh or exchange for a JWT.
    this.http = new HttpClient(
      url,
      new SessionStore(memoryStorage()),
      { autoRefresh: false, fetch: fetchImpl, headers, accessTokens: false },
      async () => false,
    );
  }

  /** Same as `createClient().from()`: typed by a generated `Database` when one is given. */
  from<Name extends RelationName<Schema>>(
    table: Name,
  ): TypedQuery<RowOf<Schema, Name>, InsertOf<Schema, Name>, UpdateOf<Schema, Name>>;
  from<Row extends object = never>(
    table: [Row] extends [never] ? never : string,
  ): TypedQuery<Row, Partial<Row>, Partial<Row>>;
  from(table: string): unknown {
    return new PostgrestQueryBuilder(this.http, table, this.compat);
  }

  /** Same as `createClient().rpc()`. */
  async rpc<Name extends FunctionName<Schema>>(
    fn: Name,
    args?: FunctionArgs<Schema, Name>,
    options: RpcOptions = {},
  ): Promise<PostgrestResponse<FunctionReturns<Schema, Name>>> {
    return callRpc<FunctionReturns<Schema, Name>>(this.http, 'public', fn, args, options);
  }
}

export function createRestClient<Database = GenericDatabase>(
  url: string,
  key?: string,
  options?: RestClientOptions,
): RestClient<Database> {
  return new RestClient<Database>(url, key, options);
}

export type { PostgrestResponse, RpcOptions } from './postgrest/types.js';
export type { TypedQuery } from './database/types.js';
