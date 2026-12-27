import crypto from 'crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parsePreviewRepos } from '../console/config';
import type { BranchInfo } from '../console/lib/manifest';
import { previewRouter } from '../console/routes/preview.routes';
import type { BranchView } from '../console/services/branch.service';
import { decide, expiredPreviews, PreviewService, pullRequestBranchName } from '../console/services/preview.service';

// Two things here cost real money or real data: provisioning for someone who
// may not ask for it, and deleting a branch that is still in use.

const SECRET = 'webhook-secret';
const SHA = 'a'.repeat(40);
const REPOS = parsePreviewRepos('acme/app=shop');

const prEvent = (action: string, pull: Record<string, unknown> = {}) => ({
  action,
  pull_request: { number: 42, head: { ref: 'feat/thing', sha: SHA, repo: { full_name: 'acme/app' } }, ...pull },
  repository: { full_name: 'acme/app' },
});

afterEach(() => vi.restoreAllMocks());

describe('PREVIEW_REPOS', () => {
  it('maps repositories to projects and reports what it cannot read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const repos = parsePreviewRepos(' Acme/App=shop , acme/api = backend, acme/orphan, =x, acme/bad=../etc');
    expect([...repos]).toEqual([['acme/app', 'shop'], ['acme/api', 'backend']]);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(parsePreviewRepos(undefined).size).toBe(0);
  });
});

describe('decide', () => {
  it('opens on open, reopen, push and ready for review', () => {
    for (const action of ['opened', 'reopened', 'synchronize', 'ready_for_review']) {
      expect(decide(prEvent(action), REPOS)).toEqual({
        action: 'open', parent: 'shop', repo: 'acme/app', pr: 42, sha: SHA, gitBranch: 'feat/thing',
      });
    }
    expect(decide(prEvent('labeled'), REPOS).action).toBe('ignore');
  });

  it('closes on close', () => {
    expect(decide(prEvent('closed'), REPOS)).toEqual({ action: 'close', parent: 'shop', repo: 'acme/app', pr: 42 });
  });

  it('never runs the SQL of a fork', () => {
    const fork = (repo: unknown) => prEvent('opened', { head: { ref: 'x', sha: SHA, repo } });
    expect(decide(fork({ full_name: 'stranger/app' }), REPOS)).toMatchObject({ reason: expect.stringMatching(/fork/) });
    expect(decide(fork(null), REPOS)).toMatchObject({ reason: expect.stringMatching(/fork/) });
  });

  it('refuses a repository that is not listed, and everything when none is', () => {
    const other = { ...prEvent('opened'), repository: { full_name: 'attacker/spend-your-disk' } };
    expect(decide(other, REPOS).action).toBe('ignore');
    expect(decide(prEvent('opened'), new Map()).action).toBe('ignore');
  });

  it('waits for a draft to be ready', () => {
    expect(decide(prEvent('opened', { draft: true }), REPOS).action).toBe('ignore');
  });

  it('ignores a payload that is not a pull request', () => {
    expect(decide({ action: 'opened' }, REPOS).action).toBe('ignore');
    expect(decide({}, REPOS).action).toBe('ignore');
    expect(decide(prEvent('opened', { head: { ref: 'x', repo: { full_name: 'acme/app' } } }), REPOS).action).toBe('ignore');
  });
});

describe('expiredPreviews', () => {
  const now = Date.parse('2026-06-10T00:00:00Z');
  const project = (name: string, pushedAt?: string) => ({
    name,
    branch: (pushedAt === undefined ? undefined : { pullRequest: { pushedAt } }) as BranchInfo | undefined,
  });

  it('picks only pull requests that went quiet', () => {
    const projects = [
      project('quiet', '2026-06-01T00:00:00Z'),
      project('active', '2026-06-09T12:00:00Z'),
      // Deleting a database on a bad date string has no undo.
      project('unreadable', 'not a date'),
      project('client-a'),
      { name: 'branch-by-hand', branch: { createdAt: '2020-01-01T00:00:00Z' } as BranchInfo },
    ];
    expect(expiredPreviews(projects, 72, now).map(p => p.name)).toEqual(['quiet']);
    expect(expiredPreviews(projects, 0, now)).toEqual([]);
    expect(expiredPreviews(projects, Number.NaN, now)).toEqual([]);
  });
});

/** A PreviewService over one in-memory branch. */
function build(outcome: Partial<BranchView> = {}) {
  const steps: string[] = [];
  let branch: BranchView | undefined;
  const branches = {
    ofPullRequest: vi.fn(async () => branch),
    create: vi.fn(async (parent: string, input: any) => {
      steps.push('create');
      branch = { project: `${parent}-${input.name}`, parent, status: 'active', domain: `${parent}-${input.name}.example.com`, ...outcome } as BranchView;
      return branch;
    }),
    updatePullRequest: vi.fn(async (_slug: string, sha: string) => void steps.push(`update ${sha.slice(0, 1)}`)),
    settled: vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      steps.push('settled');
      return branch;
    }),
    remove: vi.fn(async (_parent: string, slug: string) => {
      steps.push(`remove ${slug}`);
      branch = undefined;
      return { id: slug, name: slug, deleted: true };
    }),
  };
  const config = { secret: SECRET, repos: REPOS, githubToken: 'gh-token', ttlHours: 72 };
  const comments: string[] = [];
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    comments.push(JSON.parse(String(init?.body)).body);
    return new Response('{}', { status: 201 });
  });
  const list = vi.fn(async (): Promise<Array<{ name: string; branch?: BranchInfo }>> => []);
  const previews = new PreviewService({ branches, registry: { list }, config, scheme: 'https', fetchImpl });
  return { previews, branches, steps, comments, fetchImpl, list, config };
}

const opened = { action: 'open', parent: 'shop', repo: 'acme/app', pr: 42, sha: SHA, gitBranch: 'feat/thing' } as const;

describe('PreviewService', () => {
  it('branches the project once, then brings the branch to each new commit', async () => {
    const { previews, branches, comments, fetchImpl } = build();
    await previews.handle(opened);
    await previews.handle({ ...opened, sha: 'b'.repeat(40) });

    expect(branches.create).toHaveBeenCalledTimes(1);
    expect(branches.create).toHaveBeenCalledWith(
      'shop',
      { name: 'pr-42-app', gitBranch: 'feat/thing' },
      expect.objectContaining({ repo: 'acme/app', number: 42, sha: SHA }),
    );
    expect(branches.updatePullRequest).toHaveBeenCalledWith('shop-pr-42-app', 'b'.repeat(40));
    expect(String(fetchImpl.mock.calls[0][0])).toContain('/repos/acme/app/issues/42/comments');
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain('https://shop-pr-42-app.example.com');
  });

  it('comments the error of a commit whose migrations failed', async () => {
    const { previews, comments } = build({ status: 'failed', error: 'syntax error at "TABEL"' });
    await previews.handle(opened);
    expect(comments[0]).toContain('syntax error at "TABEL"');
  });

  it('runs the events of one pull request in order', async () => {
    const { previews, steps } = build();
    // A close that lands while the stack comes up must not find it half made.
    await Promise.all([
      previews.handle(opened),
      previews.handle({ ...opened, sha: 'b'.repeat(40) }),
      previews.handle({ action: 'close', parent: 'shop', repo: 'acme/app', pr: 42 }),
    ]);
    expect(steps).toEqual(['create', 'settled', 'update b', 'settled', 'remove shop-pr-42-app']);
  });

  it('keeps sweeping after one deletion fails', async () => {
    const { previews, branches, list } = build();
    const quiet = { parent: 'shop', pullRequest: { pushedAt: '2020-01-01T00:00:00Z' } } as BranchInfo;
    list.mockResolvedValue([{ name: 'a', branch: quiet }, { name: 'b', branch: quiet }, { name: 'client-a' }]);
    branches.remove.mockRejectedValueOnce(new Error('docker unavailable'));
    expect(await previews.sweep()).toEqual(['b']);
  });

  it('names the branch after the repository and the number', () => {
    expect(pullRequestBranchName('acme/app', 42)).toBe('pr-42-app');
    expect(pullRequestBranchName(`acme/${'x'.repeat(100)}`, 1).length).toBeLessThan(60);
  });
});

describe('POST /api/preview/github', () => {
  function app(config: Partial<ReturnType<typeof build>['config']> = {}) {
    const built = build();
    Object.assign(built.config, config);
    const handle = vi.spyOn(built.previews, 'handle').mockResolvedValue(undefined);
    const server = express();
    server.use(express.json({ verify: (req, _res, buf) => void ((req as unknown as { rawBody: Buffer }).rawBody = Buffer.from(buf)) }));
    server.use('/api/preview', previewRouter({ previews: built.previews, config: built.config }));
    return { server, handle };
  }
  const post = (server: express.Express, payload: object, event = 'pull_request', secret = SECRET) => {
    const body = JSON.stringify(payload);
    return request(server)
      .post('/api/preview/github')
      .set('content-type', 'application/json')
      .set('x-github-event', event)
      .set('x-hub-signature-256', `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`)
      .send(body);
  };

  it('acts on a signed event only', async () => {
    const { server, handle } = app();
    expect((await request(server).post('/api/preview/github').set('x-github-event', 'pull_request').send(prEvent('opened'))).status).toBe(401);
    expect((await post(server, prEvent('opened'), 'pull_request', 'not-the-secret')).status).toBe(401);
    expect(handle).not.toHaveBeenCalled();

    expect((await post(server, prEvent('opened'))).body).toMatchObject({ action: 'open', project: 'shop' });
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it('answers a ping, and says why it ignored an event', async () => {
    const { server, handle } = app();
    expect((await post(server, {}, 'ping')).body.pong).toBe(true);
    expect((await post(server, { ...prEvent('opened'), repository: { full_name: 'attacker/x' } })).body.ignored).toMatch(/PREVIEW_REPOS/);
    expect(handle).not.toHaveBeenCalled();
  });

  it('is off without a secret or without a repository', async () => {
    expect((await post(app({ secret: '' }).server, prEvent('opened'), 'pull_request', 'x')).status).toBe(404);
    expect((await post(app({ repos: new Map() }).server, prEvent('opened'))).status).toBe(404);
  });
});
