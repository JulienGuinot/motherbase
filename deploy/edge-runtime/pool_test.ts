import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { parseJob } from './protocol.ts';
import { capacityFor, egressEnv, PoolSaturatedError, wholeNumber, WorkerPool } from './pool.ts';

function job(code: string, extra: Record<string, unknown> = {}) {
  return parseJob({ code, limits: { memoryLimitMb: 128, timeoutMs: 5000 }, ...extra });
}

Deno.test('runs a function and returns its response', async () => {
  const pool = new WorkerPool();
  try {
    const result = await pool.run(job(`export default () => new Response('ok', { status: 200 });`));
    assertEquals(result.error, null);
    assertEquals(result.response?.body, 'ok');
  } finally {
    await pool.shutdown();
  }
});

Deno.test('runs imported multi-file functions with relative modules', async () => {
  const encode = (value: string) => btoa(value);
  const source = {
    entrypointPath: 'index.ts',
    files: [
      {
        path: 'index.ts',
        contentBase64: encode(
          "import { value } from './lib/value.ts'; export default () => new Response(value);",
        ),
      },
      { path: 'lib/value.ts', contentBase64: encode("export const value = 'multi-file-ok';") },
    ],
  };
  const pool = new WorkerPool();
  try {
    const result = await pool.run(job('export default () => null', { source }));
    assertEquals(result.error, null);
    assertEquals(result.response?.body, 'multi-file-ok');
  } finally {
    await pool.shutdown();
  }
});

Deno.test('reuses the same process for the same code and never across functions', async () => {
  const pool = new WorkerPool();
  try {
    const pid = `export default () => new Response(String(Deno.pid));`;
    const other = `export default () => new Response(String(Deno.pid) + '!');`;
    const first = await pool.run(job(pid));
    const second = await pool.run(job(pid));
    const third = await pool.run(job(other));
    assertEquals(first.response!.body, second.response!.body);
    assert(third.response!.body.replace('!', '') !== first.response!.body);
  } finally {
    await pool.shutdown();
  }
});

Deno.test('kills a busy loop at the timeout instead of hanging', async () => {
  const pool = new WorkerPool();
  try {
    const result = await pool.run(
      job(`export default () => { while (true) {} };`, { limits: { memoryLimitMb: 128, timeoutMs: 700 } }),
    );
    assert(result.error?.includes('timed out'), `got: ${result.error}`);
    assert(result.error?.includes('700'), `the message must name the budget, got: ${result.error}`);
  } finally {
    await pool.shutdown();
  }
});

// The RSS watchdog that enforces this reads /proc, so it is Linux only, like
// the sidecar image.
Deno.test({
  name: 'reports an out-of-memory exit as a memory limit, not a generic crash',
  ignore: Deno.build.os !== 'linux',
}, async () => {
  const pool = new WorkerPool();
  try {
    // Filled, not just allocated: an untouched buffer never leaves virtual
    // memory on Linux, and ArrayBuffers sit outside the V8 heap cap anyway.
    // Bounded at 1 GB, so a missing watchdog fails this test ("survived")
    // instead of exhausting the machine running it.
    const code = `export default () => {
      const a = [];
      for (let i = 0; i < 1024; i++) a.push(new Uint8Array(1024 * 1024).fill(1));
      return new Response('survived');
    };`;
    const result = await pool.run(job(code, { limits: { memoryLimitMb: 16, timeoutMs: 30000 } }));
    assert(result.error?.includes('memory limit'), `got: ${result.error}`);
    assert(result.error?.includes('16'), `the message must name the limit, got: ${result.error}`);
  } finally {
    await pool.shutdown();
  }
});

Deno.test('recycles a worker after its invocation budget', async () => {
  const pool = new WorkerPool({ maxInvocations: 2 });
  try {
    const code = `export default () => new Response(String(Deno.pid));`;
    const a = await pool.run(job(code));
    const b = await pool.run(job(code));
    const c = await pool.run(job(code));
    assertEquals(a.response!.body, b.response!.body);
    assert(c.response!.body !== b.response!.body, 'the third call must land on a fresh process');
  } finally {
    await pool.shutdown();
  }
});

Deno.test('evicts the least recently used worker past maxWorkers', async () => {
  const pool = new WorkerPool({ maxWorkers: 2 });
  try {
    const a = `export default () => new Response('a:' + Deno.pid);`;
    const b = `export default () => new Response('b:' + Deno.pid);`;
    const c = `export default () => new Response('c:' + Deno.pid);`;

    const aPid = (await pool.run(job(a))).response!.body;
    await pool.run(job(b));
    // Touching `a` again must make `b` the least recently used, not `a`.
    assertEquals((await pool.run(job(a))).response!.body, aPid);
    await pool.run(job(c));

    assertEquals(pool.size, 2);
    // `a` survived the eviction, so its process is still the same one.
    assertEquals((await pool.run(job(a))).response!.body, aPid);
  } finally {
    await pool.shutdown();
  }
});

Deno.test("a function's imports never resolve through or write into the sidecar's own lockfile", async () => {
  const lockfile = new URL('./deno.lock', import.meta.url);
  const before = await Deno.readTextFile(lockfile);
  const pool = new WorkerPool();
  try {
    const result = await pool.run(job(
      `import { encodeHex } from 'jsr:@std/encoding@1/hex';
       export default () => new Response(encodeHex(new TextEncoder().encode('hi')));`,
    ));
    assertEquals(result.error, null);
    assertEquals(result.response?.body, '6869');
    assertEquals(await Deno.readTextFile(lockfile), before);
  } finally {
    await pool.shutdown();
  }
});

Deno.test('concurrent calls of one function both complete, neither kills the other', async () => {
  const pool = new WorkerPool();
  try {
    const slow = `export default async () => { await new Promise(r => setTimeout(r, 400)); return new Response('done'); };`;
    // The second call arrives while the first one's worker is cached and busy.
    const firstCall = pool.run(job(slow));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const [first, second] = await Promise.all([firstCall, pool.run(job(slow))]);
    assertEquals([first.error, second.error], [null, null]);
    assertEquals([first.response?.body, second.response?.body], ['done', 'done']);
    // The overflow process was for that one call; only the cached one remains.
    assertEquals(pool.size, 1);
  } finally {
    await pool.shutdown();
  }
});

Deno.test('eviction past maxWorkers never kills a worker that is running a call', async () => {
  const pool = new WorkerPool({ maxWorkers: 1 });
  try {
    const slow = pool.run(job(`export default async () => { await new Promise(r => setTimeout(r, 500)); return new Response('slow'); };`));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const fast = await pool.run(job(`export default () => new Response('fast');`));
    assertEquals(fast.response?.body, 'fast');
    const result = await slow;
    assertEquals(result.error, null);
    assertEquals(result.response?.body, 'slow');
  } finally {
    await pool.shutdown();
  }
});

const slow = (name: string, ms: number) =>
  job(`export default async () => { await new Promise(r => setTimeout(r, ${ms})); return new Response('${name}'); };`);

Deno.test('never runs more processes than maxWorkers, and queues the calls past it', async () => {
  const pool = new WorkerPool({ maxWorkers: 2 });
  let peak = 0;
  const sampler = setInterval(() => {
    const { running, idle } = pool.stats();
    peak = Math.max(peak, running + idle);
  }, 5);
  try {
    // Six calls, half of them concurrent calls of one function.
    const calls = ['a', 'a', 'a', 'b', 'c', 'd'].map((name) => pool.run(slow(name, 60)));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assertEquals(pool.stats().queued, 4);
    const results = await Promise.all(calls);
    assertEquals(results.map((result) => result.response?.body), ['a', 'a', 'a', 'b', 'c', 'd']);
    assertEquals(peak, 2);
    assertEquals(pool.stats().queued, 0);
  } finally {
    clearInterval(sampler);
    await pool.shutdown();
  }
});

Deno.test('a queued call takes over the warm worker of its function instead of replacing it', async () => {
  const pool = new WorkerPool({ maxWorkers: 1 });
  try {
    const pid = job(`export default async () => { await new Promise(r => setTimeout(r, 100)); return new Response(String(Deno.pid)); };`);
    const [first, second] = await Promise.all([pool.run(pid), pool.run(pid)]);
    assertEquals(second.response!.body, first.response!.body);
  } finally {
    await pool.shutdown();
  }
});

Deno.test('refuses a call when the queue is full or the wait is too long', async () => {
  const pool = new WorkerPool({ maxWorkers: 1, maxQueue: 1, queueTimeoutMs: 200 });
  try {
    const running = pool.run(slow('running', 1500));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const waiting = assertRejects(() => pool.run(slow('waiting', 1)), PoolSaturatedError);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await assertRejects(() => pool.run(slow('refused', 1)), PoolSaturatedError);
    await waiting;
    assertEquals(pool.stats().rejected, 2);
    assertEquals((await running).response?.body, 'running');
    // A refusal costs nothing: the pool serves the next call.
    assertEquals((await pool.run(slow('next', 1))).response?.body, 'next');
  } finally {
    await pool.shutdown();
  }
});

Deno.test({
  name: 'stops the largest function when they are together over the shared memory',
  ignore: Deno.build.os !== 'linux',
}, async () => {
  // Each stays under its own limit; an idle worker weighs about 60 MB.
  const pool = new WorkerPool({ maxWorkers: 2, memoryBudgetMb: 150 });
  try {
    const small = pool.run(slow('small', 1500));
    const large = await pool.run(job(
      `export default async () => { const held = new Uint8Array(110 * 1024 * 1024).fill(1); await new Promise(r => setTimeout(r, 1500)); return new Response(String(held.length)); };`,
    ));
    assert(large.error?.includes('150 MB'), `got: ${large.error}`);
    assertEquals(large.overCapacity, true);
    assertEquals((await small).response?.body, 'small');
    assertEquals(pool.stats().overBudget, 1);
  } finally {
    await pool.shutdown();
  }
});

async function waitForPoolState(ready: () => boolean, message: string) {
  const deadline = Date.now() + 3000;
  while (!ready()) {
    assert(Date.now() < deadline, message);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

Deno.test('serves waiting calls in order, also when each has to replace an idle worker', async () => {
  const pool = new WorkerPool({ maxWorkers: 1, queueTimeoutMs: 15_000 });
  const calls: Promise<void>[] = [];
  try {
    const order: string[] = [];
    // Hashing precedes the queue and can finish out of order. Hold the only
    // slot with a, then observe each admission before starting the next call.
    for (const [index, name] of ['a', 'b', 'c', 'd', 'e'].entries()) {
      calls.push(pool.run(slow(name, index === 0 ? 1500 : 20)).then(result => {
        assertEquals(result.response?.body, name);
        order.push(name);
      }));
      await waitForPoolState(
        () => pool.stats().running === 1 && pool.stats().queued === index,
        'Expected ' + name + ' to enter the pool',
      );
    }
    await Promise.all(calls);
    assertEquals(order, ['a', 'b', 'c', 'd', 'e']);
  } finally {
    await Promise.all([pool.shutdown(), Promise.allSettled(calls)]);
  }
});

Deno.test({
  name: 'stops an idle worker first, and spares the running one when that is enough',
  ignore: Deno.build.os !== 'linux',
}, async () => {
  const pool = new WorkerPool({ maxWorkers: 2, memoryBudgetMb: 170 });
  try {
    await pool.run(slow('idle', 1));
    const grown = await pool.run(job(
      `export default async () => { const held = new Uint8Array(40 * 1024 * 1024).fill(1); await new Promise(r => setTimeout(r, 600)); return new Response(String(held.length)); };`,
    ));
    assertEquals(grown.error, null);
    assertEquals(pool.stats().overBudget, 0);
  } finally {
    await pool.shutdown();
  }
});

Deno.test({
  name: 'refreshes idle RSS and reclaims a warm worker under memory pressure without another call',
  ignore: Deno.build.os !== 'linux',
}, async () => {
  let filesMb = 0;
  const pool = new WorkerPool({ memoryBudgetMb: 256, ramFilesMb: () => filesMb });
  try {
    const result = await pool.run(job(`
      export default () => {
        setTimeout(() => { globalThis.held = new Uint8Array(64 * 1024 * 1024).fill(1); }, 300);
        return new Response('ok');
      };
    `));
    assertEquals(result.error, null);
    const initial = pool.stats().memoryMb;
    await waitForPoolState(() => pool.stats().memoryMb >= initial + 32, 'Idle RSS did not increase');
    assertEquals(pool.stats().idle, 1);
    filesMb = 256;
    await waitForPoolState(() => pool.stats().idle === 0, 'Idle worker was not recycled');
    assertEquals(pool.stats().overBudget, 0);
  } finally {
    await pool.shutdown();
  }
});

Deno.test('shutdown refuses the waiting calls and leaves no process behind', async () => {
  const pool = new WorkerPool({ maxWorkers: 1 });
  const running = pool.run(slow('running', 5000));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const waiting = assertRejects(() => pool.run(slow('waiting', 1)), PoolSaturatedError);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await pool.shutdown();
  await waiting;
  assert((await running).error);
  const { running: busy, idle, queued } = pool.stats();
  assertEquals([busy, idle, queued], [0, 0, 0]);
});

Deno.test('ignores a limit that is not a whole number', () => {
  assertEquals(['8', '0', '', undefined, '-1', '1.5', 'many'].map((raw) => wholeNumber(raw, 1, 6)), [8, 6, 6, 6, 6, 6, 6]);
  assertEquals(wholeNumber('0', 0, 64), 0);
});

Deno.test('sizes itself to its container', () => {
  assertEquals(capacityFor(768), { maxWorkers: 6, memoryBudgetMb: 640 });
  assertEquals(capacityFor(128), { maxWorkers: 1, memoryBudgetMb: 96 });
  assertEquals(capacityFor(8192).maxWorkers, 16);
  assertEquals(capacityFor(null), { maxWorkers: 16, memoryBudgetMb: null });
});

Deno.test('hands workers the host proxy settings and nothing else of its environment', () => {
  const host: Record<string, string> = {
    HTTPS_PROXY: 'http://proxy.internal:3128',
    NO_PROXY: 'api,localhost',
    DENO_CERT: '/etc/ssl/proxy-ca.pem',
    DATABASE_URL: 'postgresql://postgres:secret@db:5432/app',
    EDGE_RUNTIME_TOKEN: 'secret',
  };

  assertEquals(egressEnv(name => host[name]), {
    HTTPS_PROXY: 'http://proxy.internal:3128',
    NO_PROXY: 'api,localhost',
    DENO_CERT: '/etc/ssl/proxy-ca.pem',
  });
  assertEquals(egressEnv(() => undefined), {});
});

Deno.test('a function cannot reach a private address by any network API', async () => {
  const listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
  const { port } = listener.addr as Deno.NetAddr;
  (async () => {
    for await (const conn of listener) conn.close();
  })().catch(() => {});
  const pool = new WorkerPool();
  try {
    const result = await pool.run(job(`
      import net from 'node:net';
      const attempt = async (open) => { try { await open(); return 'connected'; } catch { return 'refused'; } };
      const viaNode = (host) => new Promise((ok, no) => net.connect(${port}, host, ok).on('error', no));
      export default async () => [
        await attempt(() => Deno.connect({ hostname: '127.0.0.1', port: ${port} })),
        await attempt(() => Deno.connect({ hostname: 'localhost', port: ${port} })),
        await attempt(() => Deno.connect({ hostname: '2130706433', port: ${port} })),
        await attempt(() => viaNode('127.0.0.1')),
      ];`));
    assertEquals(result.error, null);
    assertEquals(result.value, ['refused', 'refused', 'refused', 'refused']);
  } finally {
    await pool.shutdown();
    listener.close();
  }
});

Deno.test('the mail callback stays reachable when it is a private address', async () => {
  const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen: () => {} }, () => Response.json({ ok: true }));
  const pool = new WorkerPool();
  try {
    const mail = { url: `http://127.0.0.1:${server.addr.port}/mail`, token: 'one-invocation' };
    const result = await pool.run(job(`export default () => sendMail({ to: 'a@example.com' });`, { mail }));
    assertEquals(result.error, null);
    assertEquals(result.value, { ok: true });
  } finally {
    await pool.shutdown();
    await server.shutdown();
  }
});
