import { promises as fs } from 'fs';
import path from 'path';
import * as nodemailer from 'nodemailer';
import { z } from 'zod';
import { errorMessage } from '../../lib/errors';
import { HttpError } from '../helpers/http-error';
import { createSecretBox, type SecretBox } from '../helpers/secret-box';

const mailSchema = z.object({
  host: z.string().trim().min(1, 'host is required').max(253).regex(/^[a-zA-Z0-9.-]+$/, 'host must be a hostname'),
  port: z.coerce.number().int().min(1).max(65535),
  username: z.string().trim().max(320).default(''),
  /** Blank keeps the stored one. */
  password: z.string().max(1024).default(''),
  from: z.string().trim().min(3, 'from is required').max(320).regex(/^[^\r\n]+@[^\r\n]+$/, 'from must contain an address'),
}).strict();

interface StoredMail {
  host: string;
  port: number;
  username: string;
  /** Sealed with the console session secret. */
  password: string;
  from: string;
  updatedAt: string;
}

export interface ConsoleMailView {
  configured: boolean;
  host: string;
  port: number;
  username: string;
  from: string;
  updatedAt: string | null;
}

export interface ConsoleMessage {
  to: string | string[];
  subject: string;
  text: string;
}

type Transport = Pick<nodemailer.Transporter, 'verify' | 'sendMail'>;

function smtpTransport(mail: Pick<StoredMail, 'host' | 'port' | 'username'> & { password: string }): Transport {
  // Implicit TLS is port 465 only; the others upgrade with STARTTLS.
  const secure = mail.port === 465;
  return nodemailer.createTransport({
    host: mail.host,
    port: mail.port,
    secure,
    requireTLS: !secure,
    auth: mail.username ? { user: mail.username, pass: mail.password } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

/**
 * The Console's own outgoing mail: alerts, invitations and password resets.
 * Separate from each project's SMTP settings, which mail that project's users.
 */
export class ConsoleMailService {
  private readonly file: string;
  private readonly box: SecretBox;

  constructor(
    projectsDir: string,
    consoleSecret: string,
    private readonly transport: typeof smtpTransport = smtpTransport,
  ) {
    this.file = path.join(projectsDir, 'console-mail.json');
    this.box = createSecretBox(consoleSecret);
  }

  private async load(): Promise<(StoredMail & { secret: string }) | null> {
    try {
      const stored = JSON.parse(await fs.readFile(this.file, 'utf8')) as StoredMail;
      const secret = this.box.open(stored.password);
      // Unreadable after CONSOLE_JWT_SECRET is rotated: it has to be entered again.
      return secret === null ? null : { ...stored, secret };
    } catch {
      return null;
    }
  }

  async view(): Promise<ConsoleMailView> {
    const stored = await this.load();
    return {
      configured: stored !== null,
      host: stored?.host ?? '',
      port: stored?.port ?? 587,
      username: stored?.username ?? '',
      from: stored?.from ?? '',
      updatedAt: stored?.updatedAt ?? null,
    };
  }

  async configured(): Promise<boolean> {
    return (await this.load()) !== null;
  }

  /** Log in to the server first: settings that cannot send are never kept. */
  async save(input: unknown): Promise<ConsoleMailView> {
    const parsed = mailSchema.safeParse(input ?? {});
    if (!parsed.success) throw new HttpError(400, parsed.error.issues.map(issue => issue.message).join('; '));
    const { password: typed, ...next } = parsed.data;
    const password = typed || (await this.load())?.secret || '';
    if (next.username && !password) throw new HttpError(400, 'password is required');
    try {
      await this.transport({ ...next, password }).verify();
    } catch (error) {
      throw new HttpError(400, `The mail server refused the connection: ${errorMessage(error)}`);
    }
    const stored: StoredMail = { ...next, password: this.box.seal(password), updatedAt: new Date().toISOString() };
    await fs.writeFile(this.file, JSON.stringify(stored, null, 2), { mode: 0o600 });
    return this.view();
  }

  async clear(): Promise<ConsoleMailView> {
    await fs.rm(this.file, { force: true });
    return this.view();
  }

  async send(message: ConsoleMessage): Promise<void> {
    const stored = await this.load();
    if (!stored) throw new HttpError(409, 'no mail server is configured (Org settings > Notifications)');
    await this.transport({ ...stored, password: stored.secret }).sendMail({ from: stored.from, ...message });
  }

  async sendTest(to: string): Promise<{ to: string }> {
    try {
      await this.send({ to, subject: 'Motherbase: test email', text: 'The Motherbase Console can send email.' });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, `The email was not sent: ${errorMessage(error)}`);
    }
    return { to };
  }
}
