import type IContextContainer from '../context/icontext-container';
import { applyRateLimitLimits } from '../middlewares/rate-limit';
import { applyRateLimitRules } from '../middlewares/custom-rate-limit';
import { applyCaptchaConfig } from '../middlewares/captcha-guard';
import { dataPlaneRole } from '../lib/rls-pool';
import { invalidateCatalog } from './rest-api/catalog';

/** Bring what this process derived from a settings group in line with its new values. */
export async function applySettingsSideEffects(di: IContextContainer, group: string): Promise<void> {
  // AuthManager derives Better Auth's providers, plugins and trusted origins
  // from settings, so those groups need a live rebuild after every mutation.
  if (group.startsWith('auth.') || group === 'server.cors' || group === 'phone.sms') {
    di.AuthManager.reload();
  }
  if (group === 'security.rateLimit') {
    applyRateLimitLimits(await di.SettingsService.get('security.rateLimit'));
  }
  if (group === 'auth.attackProtection') {
    applyCaptchaConfig(await di.SettingsService.get('auth.attackProtection'));
  }
  if (group === 'security.rateLimitRules') {
    applyRateLimitRules(await di.SettingsService.get('security.rateLimitRules'));
  }
  if (group === 'data.retention' || group === 'logs.retention') {
    await di.DataRetentionSchedulerService.reschedule();
  }
  if (group === 'logs.retention') {
    // The buffer listener decides synchronously whether to keep a line, so
    // it reads a cached flag that has to be refreshed when it changes.
    await di.LogPersistenceService.reload();
  }
  if (group === 'backup.schedule') {
    await di.BackupSchedulerService.reschedule();
  }
}

/** Every group above that has an effect; one `auth.*` group is enough to rebuild auth. */
const GROUPS_WITH_EFFECTS = [
  'auth.attackProtection',
  'security.rateLimit',
  'security.rateLimitRules',
  'data.retention',
  'logs.retention',
  'backup.schedule',
];

/** After a restore: nothing this process read from the database describes it any more. */
export async function reloadFromDatabase(di: IContextContainer): Promise<void> {
  di.SettingsService.forgetAll();
  if (await dataPlaneRole.manageable()) await dataPlaneRole.renew(); // its grants were in the database that was replaced
  invalidateCatalog();
  for (const group of GROUPS_WITH_EFFECTS) await applySettingsSideEffects(di, group);
  await di.EdgeFunctionSchedulerService.reschedule();
}
