import { describe, expect, it } from 'vitest';
import { bundleFunctionFiles, functionGraph, MAX_FUNCTION_FILES } from '../services/admin/edge-bundler';

// `motherbase functions deploy` sends a function's directory and `_shared/`;
// it used to send `index.ts` alone, so any import of `../_shared/x.ts` failed.

describe('bundleFunctionFiles', () => {
  it('inlines the sibling and _shared files the directory sends', async () => {
    const code = await bundleFunctionFiles(
      {
        'assistant/index.ts': 'import { ask } from "./ask.ts";\nexport default (req: Request) => ask(req);\n',
        'assistant/ask.ts': 'import { rest } from "../_shared/rest.ts";\nexport const ask = (_r: Request) => rest();\n',
        '_shared/rest.ts': 'export const rest = () => new Response("from-shared");\n',
      },
      'assistant/index.ts'
    );

    expect(code).toContain('from-shared');
    expect(code).not.toMatch(/^\s*import\s/m);
  });

  it('keeps a remote import standing for Deno', async () => {
    const code = await bundleFunctionFiles(
      { 'fn/index.ts': 'import { z } from "npm:zod@3";\nexport default () => new Response(String(z));\n' },
      'fn/index.ts'
    );
    expect(code).toContain('npm:zod@3');
  });
});

describe('functionGraph', () => {
  it('refuses a body the bundler cannot use, with a 400 that says why', () => {
    expect(() => functionGraph(undefined, 'a.ts')).toThrow(/files must be an object/);
    expect(() => functionGraph({}, 'a.ts')).toThrow(/between 1 and/);
    expect(() => functionGraph({ 'a.ts': 1 }, 'a.ts')).toThrow(/must be a string/);
    expect(() => functionGraph({ 'a.ts': '' }, 'b.ts')).toThrow(/entry must name one of files/);

    const tooMany = Object.fromEntries(Array.from({ length: MAX_FUNCTION_FILES + 1 }, (_, i) => [`f${i}.ts`, '']));
    expect(() => functionGraph(tooMany, 'f0.ts')).toThrow(/between 1 and/);
  });
});
