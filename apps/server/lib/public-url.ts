import { resolveBaseUrl } from '../auth/auth-origins';
import { env } from '../config/env';

/** The address clients reach this project at, for the absolute URLs the API hands out. */
export function publicBaseUrl(): string {
  const host = env.BASE_HOST;
  return host.startsWith('http') ? host : resolveBaseUrl(host, env.IS_PRODUCTION);
}
