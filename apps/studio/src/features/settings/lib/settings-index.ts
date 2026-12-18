// Where every setting lives, in one table. Three things read it:
//  - the search at the top of Project Settings, which finds a setting whether
//    it lives under Project Settings or on a product's page;
//  - `settingsPath(group)`, so a "configure this" link anywhere in the Studio
//    lands on the form that owns the group instead of a hand-written path that
//    goes stale the day the form moves;
//  - `legacySettingsTarget(hash)`, which sends the old `/settings#key` and
//    `/auth/settings#key` links to where those forms are now.
//
// Paths are project-relative, like `linkTo` returns; `scope: 'org'` marks the
// few that live in the organisation settings instead.

import { settingsPanel } from '@/shared/lib/nav';

export interface SettingsEntry {
  label: string;
  /** Where it lives, as the operator would say it: "Authentication › Sessions". */
  where: string;
  href: string;
  keywords?: string[];
  scope?: 'project' | 'org';
}

/** The page that owns each settings-registry group (apps/server/config/settings). */
export const GROUP_PATHS: Record<string, string> = {
  'server.cors': '/settings/cors',
  'security.rateLimit': '/settings/rate-limits',
  'security.rateLimitRules': '/settings/rate-limits',
  'api.keys': '/settings/api-keys',
  'email.smtp': '/settings/email',
  'phone.sms': '/settings/sms',
  'push.fcm': '/settings/push',
  'push.apns': '/settings/push',
  'data.retention': '/settings/retention',
  'logs.retention': '/settings/retention',
  'realtime.retention': '/settings/retention',
  'backup.schedule': '/database/backups',
  'database.sqlEditor': '/database/settings',
  'git.github': '/database/migrations',
  'auth.signup': '/auth/settings',
  'auth.apiKey': '/auth/settings',
  'email.templates': '/auth/settings',
  'auth.sessions': '/auth/sessions?tab=policy',
  'auth.tokens': '/auth/sessions?tab=policy',
  'auth.social': '/auth/providers',
  'auth.oauth.custom': '/auth/providers',
  'auth.methods': '/auth/providers',
  'auth.phoneOtp': '/auth/providers',
  'auth.twoFactor': '/auth/mfa',
  'auth.passkey': '/auth/passkeys',
  'auth.rateLimits': '/auth/rate-limits',
  'auth.urls': '/auth/url-configuration',
  'auth.attackProtection': '/auth/protection',
  'auth.thirdParty': '/auth/third-party',
  'auth.hooks.signUp': '/auth/hooks',
  'auth.hooks.accessToken': '/auth/hooks',
  'auth.hooks.send': '/auth/hooks',
  'auth.hooks.events': '/auth/hooks',
  'auth.sso': '/auth/organizations',
  'auth.organization': '/auth/organizations',
  'storage.provider': '/storage?tab=settings',
  'storage.limits': '/storage?tab=settings',
  'storage.imageTransform': '/storage?tab=settings',
  'storage.policies': '/storage?tab=settings',
  'storage.s3': '/storage?tab=settings',
  'realtime.limits': '/realtime?tab=settings',
  'api.rest': '/api?tab=settings',
};

/**
 * Link to the form that edits a settings group. Pages holding more than one
 * group get the group as a hash, which scrolls to its card.
 */
export function settingsPath(group: string): string {
  const path = GROUP_PATHS[group];
  if (!path) throw new Error(`No page owns the settings group "${group}"`);
  const shared = Object.values(GROUP_PATHS).filter(p => p === path).length > 1;
  return shared ? `${path}#${group}` : path;
}

// What lives on a product's page, worded the way people look for it. The
// Project Settings sections come from the nav config itself, below.
const PRODUCT_ENTRIES: SettingsEntry[] = [
  { label: 'Sign-in providers', where: 'Authentication › Sign In / Providers', href: '/auth/providers', keywords: ['google', 'github', 'oauth', 'oidc', 'magic link', 'email sign in', 'phone sign in', 'anonymous'] },
  { label: 'Multi-factor authentication', where: 'Authentication › Multi-Factor', href: '/auth/mfa', keywords: ['mfa', '2fa', 'totp', 'two-factor', 'otp'] },
  { label: 'Passkeys', where: 'Authentication › Passkeys', href: '/auth/passkeys', keywords: ['webauthn', 'fido'] },
  { label: 'Session policy and token expiry', where: 'Authentication › Sessions', href: '/auth/sessions?tab=policy', keywords: ['jwt expiry', 'access token lifetime', 'refresh token', 'session lifetime', 'revoke sessions'] },
  { label: 'Auth rate limits', where: 'Authentication › Rate Limits', href: '/auth/rate-limits', keywords: ['emails per hour', 'sms per hour', 'sign-in attempts', '429'] },
  { label: 'Site URL and redirect URLs', where: 'Authentication › URL Configuration', href: '/auth/url-configuration', keywords: ['redirect', 'callback', 'site url', 'redirectTo'] },
  { label: 'Attack protection', where: 'Authentication › Attack Protection', href: '/auth/protection', keywords: ['captcha', 'hcaptcha', 'turnstile', 'leaked passwords', 'hibp'] },
  { label: 'Third-party auth', where: 'Authentication › Third-Party Auth', href: '/auth/third-party', keywords: ['clerk', 'firebase', 'auth0', 'cognito', 'workos', 'jwks'] },
  { label: 'Auth hooks', where: 'Authentication › Auth Hooks', href: '/auth/hooks', keywords: ['sign-up gate', 'access token claims', 'custom claims', 'delivery override', 'event webhook'] },
  { label: 'Organizations and SSO', where: 'Authentication › Organizations', href: '/auth/organizations', keywords: ['saml', 'sso', 'teams', 'members'] },
  { label: 'Sign-up and passwords', where: 'Authentication › Settings', href: '/auth/settings', keywords: ['registration', 'allow sign-ups', 'email verification', 'password length'] },
  { label: 'User API keys', where: 'Authentication › Settings', href: '/auth/settings#auth.apiKey', keywords: ['personal api keys'] },
  { label: 'Email templates', where: 'Authentication › Settings', href: '/auth/settings#email.templates', keywords: ['magic link email', 'reset password email', 'verification email', 'subject'] },
  { label: 'Postgres configuration', where: 'Database › Settings', href: '/database/settings', keywords: ['statement_timeout', 'max_connections', 'work_mem', 'postgres config', 'connection'] },
  { label: 'SQL editor permissions', where: 'Database › Settings', href: '/database/settings', keywords: ['read-only', 'allow writes', 'sql editor'] },
  { label: 'Backups and restore', where: 'Database › Backups', href: '/database/backups', keywords: ['backup schedule', 'pg_dump', 'restore', 'offsite', 'export project', 'clone'] },
  { label: 'Git repository', where: 'Database › Migrations', href: '/database/migrations', keywords: ['github', 'git sync', 'migrations repository'] },
  { label: 'Storage settings', where: 'Storage › Shared settings', href: '/storage?tab=settings', keywords: ['storage provider', 'upload limit', 'max file size', 'mime types', 'image transformations', 's3', 'storage policies'] },
  { label: 'Realtime limits', where: 'Realtime › Settings', href: '/realtime?tab=settings', keywords: ['postgres_changes', 'channels per client', 'private channels'] },
  { label: 'REST API limits', where: 'API Docs › Settings', href: '/api?tab=settings', keywords: ['max rows', 'security definer', 'rpc'] },
  { label: 'AI assistant', where: 'Organization settings › AI assistant', href: '/settings#ai', scope: 'org', keywords: ['model', 'anthropic', 'openai', 'api key', 'llm'] },
];

export const SETTINGS_ENTRIES: SettingsEntry[] = [
  ...settingsPanel.items.map(item => ({
    label: item.label,
    where: `Project Settings › ${item.group ?? item.label}`,
    href: `/settings/${item.to}`,
    keywords: item.keywords,
  })),
  ...PRODUCT_ENTRIES,
];

/**
 * Entries matching every word of the query, best first: a label that starts
 * with the query, then a label containing it, then the rest.
 */
export function searchSettings(query: string, entries: SettingsEntry[] = SETTINGS_ENTRIES, limit = 12): SettingsEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const scored: { entry: SettingsEntry; score: number }[] = [];
  for (const entry of entries) {
    const label = entry.label.toLowerCase();
    const haystack = [label, entry.where.toLowerCase(), ...(entry.keywords ?? [])].join(' ');
    if (!words.every(word => haystack.includes(word))) continue;
    const score = label.startsWith(q) ? 0 : label.includes(q) ? 1 : 2;
    scored.push({ entry, score });
  }
  return scored
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map(s => s.entry);
}

// Section keys of the tabbed Project Settings page this one replaced.
const LEGACY_SECTIONS: Record<string, string> = {
  general: '/settings/general',
  'api-keys': '/settings/api-keys',
  'jwt-keys': '/settings/jwt-keys',
  'database-access': '/settings/network-access',
  'log-drains': '/settings/log-drains',
  backend: '/settings/diagnostics',
  backups: '/database/backups',
  security: '/settings/cors',
  push: '/settings/push',
  'custom-domains': '/settings/domains',
};

/** Where an old `/settings#key` or `/auth/settings#key` link points now, if it is one. */
export function legacySettingsTarget(hash: string): string | null {
  const key = decodeURIComponent(hash.replace(/^#/, ''));
  if (!key) return null;
  if (LEGACY_SECTIONS[key]) return LEGACY_SECTIONS[key];
  return GROUP_PATHS[key] ? settingsPath(key) : null;
}
