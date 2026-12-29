import { HttpException } from '../../exceptions/http-exception';
import { errorMessage } from '../../lib/errors';

/**
 * esbuild is loaded lazily and required rather than imported: an install
 * without the platform binary must fail when an import needs it, with a
 * readable message, not when this file is imported by an unrelated unit test.
 */
let esbuild: typeof import('esbuild') | null = null;
function loadEsbuild(): typeof import('esbuild') {
  if (!esbuild) {
    try {
      esbuild = require('esbuild') as typeof import('esbuild');
    } catch {
      throw new HttpException('Edge function bundler unavailable: esbuild failed to load', 500);
    }
  }
  return esbuild;
}

// ── Imported Supabase graphs ─────────────────────────────────────────────────

/**
 * Flatten a Supabase edge function's module graph into one source file.
 *
 * A deployed Supabase function is several files (`index.ts` plus
 * `_shared/env.ts` and friends), and the eszip carries all of them. A function
 * row holds one source, so the graph is resolved here, from memory, with no
 * temp directory: every specifier the bundle holds is inlined, and anything it
 * does not hold (`https://…`, `npm:…`, `jsr:…`) is left as an import for Deno
 * to resolve when the function loads.
 */
export interface GraphModule {
  specifier: string;
  source: string;
}

const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '/index.ts', '/index.js'];

/** `a/b/../c` → `a/c`, without touching a remote specifier. */
function normalizeGraphPath(specifier: string): string {
  const parts: string[] = [];
  for (const part of specifier.replace(/^\.\//, '').split('/')) {
    if (part === '.' || part === '') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

/** The graph key an import resolves to, or null when the graph lacks it. */
function resolveInGraph(importer: string, specifier: string, files: Map<string, string>): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = importer.split('/').slice(0, -1).join('/');
  const joined = normalizeGraphPath(`${base}/${specifier}`);
  for (const extension of EXTENSIONS) {
    const candidate = `${joined}${extension}`;
    if (files.has(candidate)) return candidate;
  }
  return null;
}

export async function bundleImportedGraph(
  modules: GraphModule[],
  entrySpecifier: string
): Promise<{ code: string; external: string[] }> {
  const build = loadEsbuild();
  const files = new Map(modules.map(module => [normalizeGraphPath(module.specifier), module.source]));
  const entry = normalizeGraphPath(entrySpecifier);
  const external = new Set<string>();

  const result = await build.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'silent',
    plugins: [
      {
        name: 'supabase-eszip-graph',
        setup(plugin: any) {
          plugin.onResolve({ filter: /.*/ }, (args: any) => {
            if (args.kind === 'entry-point') return { path: entry, namespace: 'graph' };
            const resolved = resolveInGraph(args.importer, args.path, files);
            if (resolved) return { path: resolved, namespace: 'graph' };
            // Not in the bundle: leave the import standing for Deno.
            external.add(args.path);
            return { path: args.path, external: true };
          });
          plugin.onLoad({ filter: /.*/, namespace: 'graph' }, (args: any) => ({
            contents: files.get(args.path) ?? '',
            loader: 'ts',
          }));
        },
      },
    ],
  });

  return { code: result.outputFiles?.[0]?.text ?? '', external: [...external] };
}

// ── Functions deployed as a directory ────────────────────────────────────────

/** The edge runtime's own caps on a multi-file source (deploy/edge-runtime/protocol.ts). */
export const MAX_FUNCTION_FILES = 256;
export const MAX_FUNCTION_SOURCE_BYTES = 20 * 1024 * 1024;

/**
 * A function directory as the CLI sends it: every file under the function and
 * under `_shared/`, keyed by its path from the functions root
 * (`assistant/index.ts`, `_shared/rest.ts`), plus the entry's key. The files
 * never touch a disk, so a path is only a graph key. Checked here so a bad
 * body is a 400 naming the problem, not an esbuild error.
 */
export function functionGraph(files: unknown, entry: unknown): { modules: GraphModule[]; entry: string } {
  if (!files || typeof files !== 'object' || Array.isArray(files)) {
    throw new HttpException('files must be an object of { path: source }', 400);
  }
  const sources = Object.entries(files as Record<string, unknown>);
  if (sources.length === 0 || sources.length > MAX_FUNCTION_FILES) {
    throw new HttpException(`files must contain between 1 and ${MAX_FUNCTION_FILES} files`, 400);
  }
  let totalBytes = 0;
  const modules = sources.map(([specifier, source]) => {
    if (typeof source !== 'string') throw new HttpException(`files["${specifier}"] must be a string`, 400);
    totalBytes += Buffer.byteLength(source);
    return { specifier, source };
  });
  if (totalBytes > MAX_FUNCTION_SOURCE_BYTES) throw new HttpException('files exceed the 20 MB source limit', 400);
  if (typeof entry !== 'string' || !modules.some(m => normalizeGraphPath(m.specifier) === normalizeGraphPath(entry))) {
    throw new HttpException('entry must name one of files', 400);
  }
  return { modules, entry };
}

/** One source for the function row, with relative imports inlined. */
export async function bundleFunctionFiles(files: unknown, entry: unknown): Promise<string> {
  const graph = functionGraph(files, entry);
  try {
    return (await bundleImportedGraph(graph.modules, graph.entry)).code;
  } catch (error: unknown) {
    throw new HttpException(`Edge function cannot be bundled: ${errorMessage(error)}`, 400);
  }
}
