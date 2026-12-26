import { errorMessage } from '../../lib/errors';
import type { LogBuffer } from '../../lib/log-buffer';
import type { BranchInfo } from '../lib/manifest';
import type { BranchService, BranchView } from './branch.service';

/**
 * A branch per pull request: opened with the pull request, brought up to date
 * on every push, deleted when it closes.
 *
 * What an event means is decided by `decide`, a pure function over the payload;
 * the branch itself (stack, schema, migrations) is `BranchService`'s.
 */

export interface PreviewConfig {
  /** Webhook secret. Empty turns the whole feature off. */
  secret: string;
  /** Repository (`owner/name`, lower case) to the project its pull requests branch. */
  repos: ReadonlyMap<string, string>;
  /** Used only to comment on the pull request. */
  githubToken: string;
  /** Hours without a push after which a branch is deleted, 0 to never. */
  ttlHours: number;
}

export type PreviewDecision =
  | { action: 'open'; parent: string; repo: string; pr: number; sha: string; gitBranch: string }
  | { action: 'close'; parent: string; repo: string; pr: number }
  | { action: 'ignore'; reason: string };

/** GitHub `pull_request` actions that mean "the code changed". */
const OPEN_ACTIONS = new Set(['opened', 'reopened', 'synchronize', 'ready_for_review']);

/** The fields of a `pull_request` delivery this reads. All optional: it is outside input. */
interface PullRequestEvent {
  action?: unknown;
  repository?: { full_name?: unknown };
  pull_request?: {
    number?: unknown;
    draft?: unknown;
    head?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } | null };
  };
}

/** What a `pull_request` webhook should cause. */
export function decide(event: PullRequestEvent, repos: PreviewConfig['repos']): PreviewDecision {
  const ignore = (reason: string): PreviewDecision => ({ action: 'ignore', reason });
  const action = String(event?.action ?? '');
  const repo = String(event?.repository?.full_name ?? '');
  const pull = event?.pull_request;
  const pr = Number(pull?.number);
  if (!repo || !Number.isInteger(pr) || pr <= 0) return ignore('payload is not a pull_request event');

  const parent = repos.get(repo.toLowerCase());
  if (!parent) return ignore(`repository ${repo} is not in PREVIEW_REPOS`);

  if (action === 'closed') return { action: 'close', parent, repo, pr };
  if (!OPEN_ACTIONS.has(action)) return ignore(`action ${action} needs no change`);
  // The branch runs the pull request's SQL. On a public repository anyone can
  // open one from a fork, so only branches of the repository itself qualify.
  if (pull?.head?.repo?.full_name !== repo) return ignore('pull request comes from a fork');
  // A database for every work-in-progress push is a surprise hosting bill.
  if (pull.draft) return ignore('pull request is a draft');
  const sha = String(pull.head.sha ?? '');
  if (!/^[0-9a-f]{40}$/.test(sha)) return ignore('payload has no head commit');
  return { action: 'open', parent, repo, pr, sha, gitBranch: String(pull.head.ref ?? '').slice(0, 255) };
}

/**
 * Branch name of a pull request. Two repositories can branch the same project,
 * so the number alone would clash. The git branch is not part of it: it can be
 * renamed while the pull request is open.
 */
export function pullRequestBranchName(repo: string, pr: number): string {
  return `pr-${pr}-${repo.split('/').pop()!.slice(0, 40)}`;
}

/**
 * Branches of pull requests nobody pushed to for `ttlHours`. A closing webhook
 * can be missed (a failed delivery, a deleted repository, the Console down), and
 * the operator would find out through disk usage.
 */
export function expiredPreviews<T extends { branch?: BranchInfo }>(projects: T[], ttlHours: number, now = Date.now()): T[] {
  if (!(ttlHours > 0)) return [];
  return projects.filter(({ branch }) => {
    // An unreadable date is no evidence of expiry: keeping a stack costs disk,
    // deleting a database on a bad date string has no undo.
    const pushed = Date.parse(branch?.pullRequest?.pushedAt ?? '');
    return Number.isFinite(pushed) && pushed < now - ttlHours * 3_600_000;
  });
}

export function previewComment(branch: BranchView, scheme: 'http' | 'https'): string {
  if (branch.status !== 'active') {
    return [
      '### Preview branch failed',
      '',
      `\`${branch.project}\` could not be brought to this commit:`,
      '',
      '```',
      branch.error ?? 'unknown error',
      '```',
      '',
      'The next push starts it again from the project it was cut from.',
    ].join('\n');
  }
  return [
    '### Preview branch ready',
    '',
    `| API | ${scheme}://${branch.domain} |`,
    '|---|---|',
    `| Branch | \`${branch.project}\`, of \`${branch.parent}\` |`,
    '',
    'It has its own database and storage, and is deleted when this pull request closes.',
  ].join('\n');
}

interface Deps {
  branches: Pick<BranchService, 'create' | 'ofPullRequest' | 'updatePullRequest' | 'settled' | 'remove'>;
  registry: { list(): Promise<Array<{ name: string; branch?: BranchInfo }>> };
  config: PreviewConfig;
  scheme: 'http' | 'https';
  logs?: LogBuffer;
  fetchImpl?: typeof fetch;
}

export class PreviewService {
  /** The last step queued for each pull request. */
  private queue = new Map<string, Promise<void>>();

  constructor(private deps: Deps) {}

  get enabled(): boolean {
    return Boolean(this.deps.config.secret) && this.deps.config.repos.size > 0;
  }

  private log(level: 'info' | 'error', message: string) {
    this.deps.logs?.push({ level, source: 'preview', message });
  }

  /**
   * Carry out a decision. Events of one pull request run one after the other: a
   * push that lands while the branch is being created, or a close right after
   * it, has to find a branch that is ready.
   */
  handle(decision: Exclude<PreviewDecision, { action: 'ignore' }>): Promise<void> {
    const key = `${decision.repo}#${decision.pr}`;
    const step = (this.queue.get(key) ?? Promise.resolve())
      .then(() => (decision.action === 'close' ? this.close(decision) : this.open(decision)))
      .catch(error => this.log('error', `${decision.action} ${key} failed: ${errorMessage(error)}`))
      .finally(() => {
        if (this.queue.get(key) === step) this.queue.delete(key);
      });
    this.queue.set(key, step);
    return step;
  }

  private async open({ parent, repo, pr, sha, gitBranch }: Extract<PreviewDecision, { action: 'open' }>): Promise<void> {
    const existing = await this.deps.branches.ofPullRequest(parent, repo, pr);
    this.log('info', `${existing ? 'updating' : 'creating'} the branch of ${repo}#${pr}`);
    if (existing) {
      await this.deps.branches.updatePullRequest(existing.project, sha);
    }
    const slug = existing?.project ?? (await this.deps.branches.create(
      parent,
      { name: pullRequestBranchName(repo, pr), gitBranch },
      { repo, number: pr, sha, pushedAt: new Date().toISOString() },
    )).project;
    const branch = await this.deps.branches.settled(slug);
    // One comment to say where it is, and one each time a push breaks it.
    if (branch && (!existing || branch.status !== 'active')) await this.comment(repo, pr, previewComment(branch, this.deps.scheme));
  }

  private async close({ parent, repo, pr }: Extract<PreviewDecision, { action: 'close' }>): Promise<void> {
    const branch = await this.deps.branches.ofPullRequest(parent, repo, pr);
    if (!branch) return;
    this.log('info', `deleting the branch of ${repo}#${pr}`);
    await this.deps.branches.remove(parent, branch.project);
  }

  /** Delete the branches whose pull request went quiet; returns their project names. */
  async sweep(): Promise<string[]> {
    const removed: string[] = [];
    for (const { name, branch } of expiredPreviews(await this.deps.registry.list(), this.deps.config.ttlHours)) {
      try {
        this.log('info', `deleting ${name}: no push for ${this.deps.config.ttlHours} h`);
        await this.deps.branches.remove(branch!.parent, name);
        removed.push(name);
      } catch (error) {
        this.log('error', `could not delete ${name}: ${errorMessage(error)}`);
      }
    }
    return removed;
  }

  /** A courtesy: failing to post one must not fail the branch that is already up. */
  private async comment(repo: string, pr: number, body: string): Promise<void> {
    const { githubToken } = this.deps.config;
    if (!githubToken) return;
    try {
      const response = await (this.deps.fetchImpl ?? fetch)(`https://api.github.com/repos/${repo}/issues/${pr}/comments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${githubToken}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ body }),
      });
      if (!response.ok) this.log('error', `could not comment on ${repo}#${pr}: GitHub answered ${response.status}`);
    } catch (error) {
      this.log('error', `could not comment on ${repo}#${pr}: ${errorMessage(error)}`);
    }
  }
}
