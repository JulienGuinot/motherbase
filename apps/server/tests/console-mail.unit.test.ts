import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsoleMailService } from '../console/services/console-mail.service';

const SMTP = { host: 'smtp.example.com', port: 587, username: 'console', password: 'hunter2', from: 'Motherbase <ops@example.com>' };

describe('ConsoleMailService', () => {
  let dir: string;
  const verify = vi.fn(async () => true as const);
  const sendMail = vi.fn(async () => ({}));
  const transport = vi.fn(() => ({ verify, sendMail }) as never);
  const service = (secret = 'console-secret') => new ConsoleMailService(dir, secret, transport);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-mail-'));
    vi.clearAllMocks();
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('keeps the password sealed, never returns it, and reuses it on an edit', async () => {
    const view = await service().save(SMTP);
    expect(view).toMatchObject({ configured: true, host: 'smtp.example.com' });
    expect(JSON.stringify(view)).not.toContain('hunter2');
    expect(await fs.readFile(path.join(dir, 'console-mail.json'), 'utf8')).not.toContain('hunter2');

    await service().save({ ...SMTP, password: '', from: 'new@example.com' });
    expect(transport).toHaveBeenLastCalledWith(expect.objectContaining({ password: 'hunter2' }));
    await service().send({ to: 'a@b.c', subject: 's', text: 't' });
    expect(sendMail).toHaveBeenCalledWith({ from: 'new@example.com', to: 'a@b.c', subject: 's', text: 't' });
  });

  it('refuses settings the mail server does not accept, and keeps the previous ones', async () => {
    await service().save(SMTP);
    verify.mockRejectedValueOnce(new Error('535 bad credentials'));
    await expect(service().save({ ...SMTP, host: 'other.example.com' })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('535') });
    expect((await service().view()).host).toBe('smtp.example.com');
  });

  it('refuses a sender that would inject a header', async () => {
    await expect(service().save({ ...SMTP, from: 'a@b.c\r\nBcc: x@y.z' })).rejects.toMatchObject({ status: 400 });
  });

  it('counts as not configured once the console secret changed', async () => {
    await service().save(SMTP);
    expect(await service('rotated').configured()).toBe(false);
    await expect(service('rotated').send({ to: 'a@b.c', subject: '', text: '' })).rejects.toMatchObject({ status: 409 });
  });
});
