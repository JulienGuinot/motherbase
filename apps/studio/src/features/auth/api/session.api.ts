import { api } from '@/shared/lib/api';

interface ConsoleLoginResult {
  data?: {
    twoFactor?: boolean;
    mustChangePassword?: boolean;
  };
  twoFactor?: boolean;
  mustChangePassword?: boolean;
}

export const sessionApi = {
  consoleLogin: (email: string, password: string) =>
    api.post('/platform/login', { email, password }).then(r => r.data as ConsoleLoginResult),
  // Second step of a console 2FA sign-in. The short-lived cookie from /login
  // scopes this call; Better Auth answers with the real session cookie.
  verifyConsole2fa: (code: string, trustDevice = false) =>
    api.post('/auth/two-factor/verify-totp', { code, trustDevice }),
};
