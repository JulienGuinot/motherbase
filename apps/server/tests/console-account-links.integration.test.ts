import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConsoleAuth, migrateConsoleAuth, type ConsoleAuthCfg } from '../console/auth/instance';
import { accountLinksRouter } from '../console/routes/account-links.routes';
import { usersRouter } from '../console/routes/users.routes';
import { AccountLinksService } from '../console/services/account-links.service';
import { PlatformUsersService } from '../console/services/users.service';
import { LogBuffer } from '../lib/log-buffer';

const CONSOLE = 'https://console.example.com';

describe('Console invitations and forgotten passwords', () => {
  let dir: string;
  let users: PlatformUsersService;
  let app: express.Express;
  let mailConfigured: boolean;
  const send = vi.fn(async (_message: { to: string | string[]; subject: string; text: string }) => undefined);
  const audit = { append: vi.fn() };
  const tokenIn = (text: string) => /set-password#(\S+)/.exec(text)![1];

  beforeEach(async () => {
    vi.clearAllMocks();
    mailConfigured = true;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-links-'));
    const cfg: ConsoleAuthCfg = { projectsDir: dir, secret: 'x'.repeat(40), baseURL: CONSOLE, mode: 'dev' };
    await migrateConsoleAuth(cfg);
    users = new PlatformUsersService(createConsoleAuth(cfg));
    const accountLinks = new AccountLinksService({ users, mail: { configured: async () => mailConfigured, send }, publicUrl: CONSOLE });
    app = express();
    app.use(express.json());
    app.use('/api/platform', accountLinksRouter({
      accountLinks, users, limiter: (_req, _res, next) => next(), audit: audit as never, logs: new LogBuffer(10),
    }));
    app.use('/api/platform/users', usersRouter({
      users,
      accountLinks,
      requireSession: (req, _res, next) => { Object.assign(req, { user: { id: 'me', email: 'me@x.io', role: 'owner', projects: [] } }); next(); },
    }));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const invite = () => request(app).post('/api/platform/users').send({ email: 'new@x.io', role: 'developer', projects: ['shop'] });
  const choose = (token: string, password: string) => request(app).post('/api/platform/password/reset').send({ token, password });
  const forgot = (email: string) => request(app).post('/api/platform/password/forgot').send({ email });

  it('mails an invitation that sets the password once', async () => {
    const created = await invite();
    expect(created.status).toBe(201);
    expect(created.body.data.invitation).toMatchObject({ mailError: null, link: expect.stringContaining(`${CONSOLE}/studio/set-password#`) });
    const token = tokenIn(send.mock.calls[0][0].text);

    expect((await choose(token, 'short')).status).toBe(400);
    expect((await choose(token, 'a-good-password')).body.data).toEqual({ email: 'new@x.io' });
    const user = (await users.findByEmail('new@x.io'))!;
    expect(user.mustChangePassword).toBe(false);
    expect(await users.verifyPassword(user.id, 'a-good-password')).toBe(true);
    expect((await choose(token, 'another-password')).status).toBe(400);
  });

  it('hands the link to the owner when nothing can be mailed', async () => {
    mailConfigured = false;
    const { invitation } = (await invite()).body.data;
    expect(invitation.mailError).toMatch(/no mail server/);
    expect((await choose(tokenIn(invitation.link), 'a-good-password')).status).toBe(200);
    expect((await forgot('new@x.io')).status).toBe(409);
  });

  it('answers a forgotten password the same for an account that does not exist', async () => {
    await users.create({ email: 'op@x.io', password: 'old-password', role: 'admin' });
    const known = await forgot('op@x.io');
    const unknown = await forgot('nobody@x.io');
    expect([known.status, known.body]).toEqual([unknown.status, unknown.body]);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][0].to).toBe('op@x.io');
    await forgot('op@x.io');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('refuses an expired link, a disabled account, and a link older than the last password change', async () => {
    const user = await users.create({ email: 'op@x.io', password: 'old-password', role: 'admin' });
    const expired = await users.createPasswordToken(user.id, -1);
    expect((await choose(expired.token, 'a-good-password')).status).toBe(400);

    const older = await users.createPasswordToken(user.id, 60_000);
    await users.setPassword(user.id, 'changed-meanwhile');
    expect((await choose(older.token, 'a-good-password')).status).toBe(400);

    const disabled = await users.createPasswordToken(user.id, 60_000);
    await users.update(user.id, { disabled: true });
    expect((await choose(disabled.token, 'a-good-password')).status).toBe(400);
    expect(await users.verifyPassword(user.id, 'changed-meanwhile')).toBe(true);
  });

  it('keeps no usable token in the database', async () => {
    const user = await users.create({ email: 'op@x.io', password: 'old-password', role: 'admin' });
    const { token } = await users.createPasswordToken(user.id, 60_000);
    for (const file of fs.readdirSync(dir)) expect(fs.readFileSync(path.join(dir, file)).includes(token)).toBe(false);
  });
});
