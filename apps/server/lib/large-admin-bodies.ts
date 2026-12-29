/**
 * Admin routes whose bodies carry whole directories from the CLI: a project's
 * migrations (`db diff`, `db reset`) and a function with its `_shared/` files
 * (`functions deploy`). The general JSON parser keeps express's 100kb default;
 * these get their own, in the project API (`app.ts`) and in the console that
 * proxies to it (`console/server.ts`). Paths are relative to the admin root.
 */
export const LARGE_ADMIN_BODY_PATHS = ['/db', '/edge-functions'] as const;

/** Above the edge runtime's 20 MB source cap, with room for JSON escaping. */
export const LARGE_ADMIN_BODY_LIMIT = '25mb';
