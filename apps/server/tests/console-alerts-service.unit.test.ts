import { describe, expect, it, vi } from 'vitest';
import { AlertsService, webhookBody, type AlertsDeps, type PlatformAlert } from '../console/services/alerts.service';
import { OutboundHttpClient } from '../services/http/outbound-http-client.service';

const HOOK = 'https://hooks.example.com/alerts';
const GIB = 1024 ** 3;

function setup(patch: Partial<AlertsDeps> = {}) {
  const world = {
    now: Date.parse('2026-12-26T10:00:00Z'),
    settings: { alertWebhookUrl: HOOK } as Record<string, string>,
    projects: [{ name: 'shop', status: 'running', createdAt: '2026-01-01T00:00:00Z' }],
    ready: true,
    busy: false,
    diskPercent: 40,
    cpu: 5,
    jobAlerts: [] as unknown[],
    archiveError: null as string | null,
    mail: false,
  };
  const request = vi.fn(async (_url: string, _options?: unknown) => new Response(null, { status: 204 }));
  const send = vi.fn(async () => undefined);
  const service = new AlertsService({
    settings: { load: async () => world.settings },
    metrics: {
      perProject: async () => ({ projects: [{ project: 'shop', containers: 1, cpuPercent: world.cpu, memUsed: 1, memPercent: 5 }] }) as never,
      hostDisk: async () => ({ path: '/', total: 100 * GIB, used: 0, free: 3 * GIB, percent: world.diskPercent }),
    },
    registry: { list: async () => world.projects },
    orchestrator: { readMeteredLimits: async () => ({}) },
    admin: { ready: async () => world.ready, request: (async () => ({ alerts: world.jobAlerts })) as never },
    releases: { isBusy: () => world.busy },
    serverBackup: { view: async () => ({ lastArchiveError: world.archiveError }) },
    mail: { configured: async () => world.mail, send },
    adminEmail: () => 'owner@example.com',
    httpClient: { request } as never,
    now: () => world.now,
    ...patch,
  });
  const check = async (times = 1) => {
    for (let i = 0; i < times; i += 1) { await service.checkOnce(); world.now += 30_000; }
  };
  const posted = () => request.mock.calls.map(([, options]) => JSON.parse((options as { body: string }).body));
  return { world, check, posted, request, send };
}

describe('AlertsService', () => {
  it('says a project is down after two minutes, once, and says when it is back', async () => {
    const { world, check, posted } = setup();
    world.ready = false;
    await check(3);
    expect(posted()).toEqual([]);
    await check(10);
    expect(posted()).toMatchObject([{ kind: 'project_down', project: 'shop', resolved: false }]);

    world.ready = true;
    await check(4);
    expect(posted()).toHaveLength(2);
    expect(posted()[1]).toMatchObject({ kind: 'project_down', resolved: true });
  });

  it('stays quiet for a restart, an update, a first boot and a project stopped on purpose', async () => {
    const { world, check, posted } = setup();
    world.ready = false;
    await check(2);
    world.ready = true;
    await check(1);
    world.ready = false;
    world.busy = true;
    await check(6);
    world.busy = false;
    world.projects = [{ name: 'shop', status: 'running', createdAt: new Date(world.now).toISOString() }];
    await check(6);
    world.projects = [{ name: 'shop', status: 'stopped', createdAt: '2026-01-01T00:00:00Z' }];
    await check(6);
    expect(posted()).toEqual([]);
  });

  it('reports a full disk, a failed backup and a failed server archive at once', async () => {
    const { world, check, posted } = setup();
    world.diskPercent = 93;
    world.archiveError = 'bucket not found';
    world.jobAlerts = [{ kind: 'consecutive_failures', job: 'backup', level: 'critical', message: 'pg_dump: disk full', detail: {} }];
    await check();
    expect(posted().map(body => body.title).sort()).toEqual([
      'Backups of "shop" are failing',
      'The server archive was not copied off-site',
      'The server disk is 93% full',
    ]);
  });

  it('reminds once a day while a problem lasts', async () => {
    const { world, check, posted } = setup();
    world.diskPercent = 93;
    await check(5);
    expect(posted()).toHaveLength(1);
    world.now += 24 * 60 * 60_000;
    await check(5);
    expect(posted()).toHaveLength(2);
  });

  it('ignores a spike and reports sustained load', async () => {
    const { world, check, posted } = setup();
    world.cpu = 99;
    await check(3);
    world.cpu = 5;
    await check(1);
    expect(posted()).toEqual([]);
    world.cpu = 99;
    await check(4);
    expect(posted()).toMatchObject([{ kind: 'resources', project: 'shop' }]);
  });

  it('mails the owner by default, and the chosen addresses when there are some', async () => {
    const { world, check, send } = setup();
    world.settings = {};
    world.mail = true;
    world.diskPercent = 95;
    await check();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ to: ['owner@example.com'], subject: '[Motherbase] The server disk is 95% full' }));
    world.settings = { alertEmails: 'a@b.c, d@e.f' };
    world.diskPercent = 10;
    await check();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ to: ['a@b.c', 'd@e.f'], subject: expect.stringContaining('Resolved') }));
  });

  it('tries again when no channel took the alert', async () => {
    const { world, check, request } = setup();
    world.diskPercent = 95;
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await check(3);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('measures nothing when there is nobody to tell', async () => {
    const list = vi.fn();
    const { world, check } = setup({ registry: { list } });
    world.settings = {};
    await check();
    expect(list).not.toHaveBeenCalled();
  });

  it('never reaches a private webhook address', async () => {
    const httpRequest = vi.fn();
    const { world, check } = setup({ httpClient: new OutboundHttpClient({ httpRequest: httpRequest as never }) });
    world.settings = { alertWebhookUrl: 'http://127.0.0.1/internal' };
    world.diskPercent = 95;
    await check();
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('formats Discord and Slack messages', () => {
    const alert: PlatformAlert = { key: 'disk', kind: 'disk_full', project: null, title: 'Full', detail: 'x', after: 1 };
    expect(JSON.parse(webhookBody('https://discord.com/api/webhooks/1', alert, false, ''))).toEqual({ content: '⚠️ Full\nx' });
    expect(JSON.parse(webhookBody('https://hooks.slack.com/x', alert, true, ''))).toEqual({ text: '✅ Resolved Full\nx' });
  });
});
