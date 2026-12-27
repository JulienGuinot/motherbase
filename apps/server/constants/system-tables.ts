/** Schemas the platform and its extensions own: credentials, sessions, settings, scheduled SQL. */
const SYSTEM_SCHEMAS = new Set([
  'auth', 'platform', 'storage', 'realtime', 'vault', 'cron', 'pgmq', 'net', 'extensions',
]);

/**
 * The Prisma models of those schemas, which the row editor also accepts by
 * model name (`/tables/Session/rows`). Listed rather than read from Prisma
 * because the Console, which decides on them, runs without its client;
 * `admin-rbac-contract.unit.test.ts` fails when a model is missing.
 */
const SYSTEM_MODELS = new Set([
  'User', 'Session', 'Account', 'Verification', 'PkceCode', 'AuthAuditLogEntry', 'Jwks', 'TwoFactor',
  'Organization', 'Member', 'Invitation', 'Passkey', 'ApiKey', 'SsoProvider', 'Team', 'TeamMember',
  'Device', 'AppSetting', 'Webhook', 'WebhookDelivery', 'EdgeFunction', 'EdgeFunctionLog', 'EdgeFunctionSecret',
  'ProjectApiKey', 'RealtimeOutbox', 'RealtimeWatchedTable', 'SchemaMigration', 'GitRepoLink', 'RequestLog', 'RestWriteRequest',
  'RestWriteChange', 'LogDrain', 'StudioContent', 'StudioContentFolder',
  'File', 'Bucket', 'S3AccessKey', 'S3MultipartUpload', 'S3MultipartPart', 'BucketToken', 'BucketCors',
  'BucketWebhook', 'BucketDeletionJob',
]);

/**
 * Whether a table as `/tables/:model` names it (`Session`, `auth.session`)
 * belongs to the platform. Case matters, as it does to the row editor: a bare
 * `account` is the app's own `public.account`.
 */
export function isSystemTable(model: string): boolean {
  const dot = model.indexOf('.');
  return dot === -1 ? SYSTEM_MODELS.has(model) : SYSTEM_SCHEMAS.has(model.slice(0, dot));
}
