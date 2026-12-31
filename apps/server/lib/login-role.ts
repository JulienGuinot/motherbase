import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { env } from '../config/env';
import { errorCode } from './errors';
import prisma from './prisma';

const INVALID_PASSWORD = '28P01';

interface LoginRoleOptions {
  name: string;
  /** Beyond LOGIN, and the refusals every one of them gets. */
  attributes: string;
  /** Statements that give it what it needs, safe to run again. */
  grants: string[];
  /** What its password is derived from, with JWT_SECRET. */
  passwordLabel: string;
}

/**
 * A Postgres role this API logs in as, with less than the superuser of
 * DATABASE_URL. It has a connection of its own because `SET ROLE` on the
 * superuser's would be no boundary: `RESET ROLE` undoes it from inside a query.
 */
export class LoginRole {
  readonly name: string;
  private ready: Promise<void> | null = null;

  constructor(private readonly options: LoginRoleOptions) {
    this.name = options.name;
  }

  /** Create the role or bring it up to date, once per process. */
  ensure(): Promise<void> {
    this.ready ??= this.setUp().catch(error => {
      this.ready = null;
      throw error;
    });
    return this.ready;
  }

  /**
   * Whether DATABASE_URL may manage this role. It is the superuser in every stack
   * Motherbase sets up, but someone may point the API at a database of theirs.
   */
  async manageable(): Promise<boolean> {
    const [me] = await prisma.$queryRaw<Array<{ rolsuper: boolean }>>`
      SELECT rolsuper FROM pg_roles WHERE rolname = current_user`;
    return me?.rolsuper === true;
  }

  /** Do it again: the role was altered, or a restore replaced what it was granted. */
  renew(): Promise<void> {
    this.ready = null;
    return this.ensure();
  }

  /** DATABASE_URL, as this role. */
  url(): string {
    const url = new URL(env.DATABASE_URL);
    url.username = this.name;
    url.password = this.password();
    return url.toString();
  }

  /** `connect`, and once more if the role was given another password since it was set up. */
  async connecting<T>(connect: () => Promise<T>): Promise<T> {
    return connect().catch(async error => {
      if (errorCode(error) !== INVALID_PASSWORD) throw error;
      await this.renew();
      return connect();
    });
  }

  private async setUp(): Promise<void> {
    const { name, attributes, grants } = this.options;
    await prisma.$transaction(async tx => {
      // Two processes starting together would otherwise update the same catalog rows.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`login-role:${name}`}))`;
      await tx.$executeRawUnsafe(`
        DO $$ BEGIN
          CREATE ROLE ${name};
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
        END $$`);
      await tx.$executeRawUnsafe(
        `ALTER ROLE ${name} WITH LOGIN ${attributes} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
           PASSWORD '${scramVerifier(this.password())}'`
      );
      for (const grant of grants) await tx.$executeRawUnsafe(grant);
    });
  }

  /** Derived, so every process of the project agrees on it and nothing has to store it. */
  private password(): string {
    return createHmac('sha256', env.JWT_SECRET).update(this.options.passwordLabel).digest('hex');
  }
}

/** The SCRAM verifier Postgres stores: sent instead of the password, which would show in its logs and statistics. */
function scramVerifier(password: string): string {
  const iterations = 4096;
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const hmac = (text: string) => createHmac('sha256', salted).update(text).digest();
  const storedKey = createHash('sha256').update(hmac('Client Key')).digest('base64');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey}:${hmac('Server Key').toString('base64')}`;
}
