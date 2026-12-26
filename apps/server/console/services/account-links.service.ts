import { errorMessage } from '../../lib/errors';
import { HttpError } from '../helpers/http-error';
import type { ConsoleMailService } from './console-mail.service';
import type { PlatformUsersService, User } from './users.service';

const HOUR_MS = 60 * 60_000;
const INVITATION_MS = 7 * 24 * HOUR_MS;
const RESET_MS = HOUR_MS;
/** One reset email per account and per minute, whoever asks. */
const RESEND_MS = 60_000;

export interface Invitation {
  link: string;
  expiresAt: string;
  /** Null when it was mailed. Otherwise why not, and the link has to be handed over. */
  mailError: string | null;
}

export interface AccountLinksDeps {
  users: PlatformUsersService;
  mail: Pick<ConsoleMailService, 'configured' | 'send'>;
  /** Where operators open the Console. Configured, never read from a request: a forged Host must not end up in an email. */
  publicUrl: string;
  logs?: { push(entry: { level: 'warn'; source: string; message: string }): void };
}

/** Single-use links that let someone choose their Console password: an invitation, or a forgotten one. */
export class AccountLinksService {
  private readonly lastReset = new Map<string, number>();

  constructor(private readonly deps: AccountLinksDeps) {}

  private async link(user: User, ttlMs: number): Promise<{ link: string; expiresAt: string }> {
    const { token, expiresAt } = await this.deps.users.createPasswordToken(user.id, ttlMs);
    // In the fragment, so that it reaches no access log and no Referer header.
    return { link: `${this.deps.publicUrl}/studio/set-password#${token}`, expiresAt: expiresAt.toISOString() };
  }

  /** The link always comes back to the owner who invites: a Console without a mail server can invite too. */
  async invite(user: User): Promise<Invitation> {
    if (user.disabled) throw new HttpError(409, 'this user is disabled');
    const { link, expiresAt } = await this.link(user, INVITATION_MS);
    if (!(await this.deps.mail.configured())) return { link, expiresAt, mailError: 'no mail server is configured' };
    try {
      await this.deps.mail.send({
        to: user.email,
        subject: 'Your access to Motherbase',
        text: `You were given access to a Motherbase Console.\n\nChoose your password here within 7 days:\n${link}\n\nThen sign in at ${this.deps.publicUrl} with ${user.email}.`,
      });
      return { link, expiresAt, mailError: null };
    } catch (error) {
      return { link, expiresAt, mailError: errorMessage(error) };
    }
  }

  /** Answers the same whether the account exists or not. */
  async requestReset(email: string): Promise<void> {
    if (!(await this.deps.mail.configured())) {
      throw new HttpError(409, 'This Console cannot send email. Ask an owner for a new link.');
    }
    // Not awaited: the time an SMTP exchange takes would tell which accounts exist.
    void this.sendReset(email).catch(error => {
      this.deps.logs?.push({ level: 'warn', source: 'console', message: `password reset email not sent: ${errorMessage(error)}` });
    });
  }

  private async sendReset(email: string): Promise<void> {
    const user = await this.deps.users.findByEmail(email);
    if (!user || user.disabled) return;
    if (Date.now() - (this.lastReset.get(user.id) ?? 0) < RESEND_MS) return;
    this.lastReset.set(user.id, Date.now());
    const { link } = await this.link(user, RESET_MS);
    await this.deps.mail.send({
      to: user.email,
      subject: 'Reset your Motherbase password',
      text: `Choose a new password here within the hour:\n${link}\n\nIf you did not ask for this, ignore it: your password has not changed.`,
    });
  }
}
