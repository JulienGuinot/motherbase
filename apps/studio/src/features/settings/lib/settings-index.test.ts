import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { settingsPanel } from '@/shared/lib/nav';
import { GROUP_PATHS, SETTINGS_ENTRIES, legacySettingsTarget, searchSettings, settingsPath } from '@/features/settings/lib/settings-index';
import { SETTINGS_SECTIONS } from '@/features/settings/sections';

const app = join(dirname(fileURLToPath(import.meta.url)), '../../../../app');
const sectionSlugs = new Set(settingsPanel.items.map(item => item.to));

/** Whether a project-relative path is a page that exists. */
function routeExists(href: string): boolean {
  const path = href.split(/[?#]/)[0];
  const settingsSection = path.match(/^\/settings\/([^/]+)$/);
  if (settingsSection) return sectionSlugs.has(settingsSection[1]) && existsSync(join(app, 'p/[id]/settings/[section]/page.tsx'));
  return existsSync(join(app, 'p/[id]', path, 'page.tsx'));
}

describe('settings index', () => {
  it('points every group and every entry at a page that exists', () => {
    for (const path of Object.values(GROUP_PATHS)) expect(routeExists(path), path).toBe(true);
    for (const entry of SETTINGS_ENTRIES.filter(e => e.scope !== 'org')) expect(routeExists(entry.href), entry.href).toBe(true);
  });

  it('renders a section for every Project Settings nav entry, and no other', () => {
    expect(Object.keys(SETTINGS_SECTIONS).sort()).toEqual([...sectionSlugs].sort());
  });

  it('lets the search reach every page that owns a group', () => {
    const searchable = new Set(SETTINGS_ENTRIES.map(entry => entry.href.split('#')[0]));
    for (const path of new Set(Object.values(GROUP_PATHS))) expect(searchable.has(path), path).toBe(true);
  });

  it('adds the group as a hash only where a page holds several', () => {
    expect(settingsPath('server.cors')).toBe('/settings/cors');
    expect(settingsPath('logs.retention')).toBe('/settings/retention#logs.retention');
    expect(() => settingsPath('nope')).toThrow(/nope/);
  });
});

describe('searchSettings', () => {
  it('finds SMTP by the word people type, though no label says it', () => {
    expect(searchSettings('smtp')[0]?.href).toBe('/settings/email');
  });
  it('finds a setting that lives on a product page', () => {
    expect(searchSettings('captcha')[0]).toMatchObject({ href: '/auth/protection', where: 'Authentication › Attack Protection' });
  });
  it('ranks a label match above a keyword match, and needs every word', () => {
    expect(searchSettings('rate limits').map(e => e.label).slice(0, 2)).toEqual(['Rate limits', 'Auth rate limits']);
    expect(searchSettings('smtp captcha')).toEqual([]);
    expect(searchSettings('  ')).toEqual([]);
  });
});

describe('legacySettingsTarget', () => {
  it('sends the old tab keys and group keys to the new pages', () => {
    expect(legacySettingsTarget('#security')).toBe('/settings/cors');
    expect(legacySettingsTarget('#database-access')).toBe('/settings/network-access');
    expect(legacySettingsTarget('#backups')).toBe('/database/backups');
    expect(legacySettingsTarget('#email.smtp')).toBe('/settings/email');
    expect(legacySettingsTarget('#data.retention')).toBe('/settings/retention#data.retention');
  });
  it('ignores an empty or unknown hash', () => {
    expect(legacySettingsTarget('')).toBeNull();
    expect(legacySettingsTarget('#whatever')).toBeNull();
  });
});
