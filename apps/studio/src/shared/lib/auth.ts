/**
 * What this browser remembers about its session. The credential itself is an
 * HttpOnly cookie that no script can read; this only says whether to show the
 * login page, and the server checks the cookie on every request.
 */
const SIGNED_IN_KEY = 'console.signedIn';
const PASSWORD_CHANGE_KEY = 'console.mustChangePassword';
// Why the last sign-out happened, so the login screen can say so instead of
// appearing for no visible reason mid-task. Read once, then discarded.
const SIGN_OUT_REASON_KEY = 'console.signedOutReason';
/** Where releases up to 1.6 kept the session token, readable by any script. */
const LEGACY_TOKEN_KEYS = ['console.accessToken', 'console.refreshToken'];

export type SignOutReason = 'expired';

function readStorage(key: string): string | null {
  return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
}

function writeStorage(key: string, value: string | null): void {
  if (typeof localStorage === 'undefined') return;
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
}

/** Try the existing cookie once. A renamed production cookie requires a new sign-in. */
function dropLegacyTokens(): boolean {
  const had = LEGACY_TOKEN_KEYS.some(key => readStorage(key) !== null);
  for (const key of LEGACY_TOKEN_KEYS) writeStorage(key, null);
  if (had) writeStorage(SIGNED_IN_KEY, 'true');
  return had;
}

let signedIn = dropLegacyTokens() || readStorage(SIGNED_IN_KEY) === 'true';
let passwordChangeRequired = readStorage(PASSWORD_CHANGE_KEY) === 'true';

export const auth = {
  mustChangePassword: () => passwordChangeRequired,
  /** The server just set the session cookie. */
  signedIn(options: { mustChangePassword: boolean }) {
    signedIn = true;
    passwordChangeRequired = options.mustChangePassword;
    writeStorage(SIGNED_IN_KEY, 'true');
    writeStorage(PASSWORD_CHANGE_KEY, passwordChangeRequired ? 'true' : null);
  },
  requirePasswordChange() {
    passwordChangeRequired = true;
    writeStorage(PASSWORD_CHANGE_KEY, 'true');
  },
  completePasswordChange() {
    passwordChangeRequired = false;
    writeStorage(PASSWORD_CHANGE_KEY, null);
  },
  clear(reason?: SignOutReason) {
    signedIn = false;
    passwordChangeRequired = false;
    writeStorage(SIGNED_IN_KEY, null);
    writeStorage(PASSWORD_CHANGE_KEY, null);
    writeStorage(SIGN_OUT_REASON_KEY, reason ?? null);
  },
  /** Consume the reason for the last involuntary sign-out, if there was one. */
  takeSignOutReason(): SignOutReason | null {
    const reason = readStorage(SIGN_OUT_REASON_KEY);
    writeStorage(SIGN_OUT_REASON_KEY, null);
    return reason === 'expired' ? reason : null;
  },
  isAuthed: () => signedIn,
};
