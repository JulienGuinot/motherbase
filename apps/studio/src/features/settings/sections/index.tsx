'use client';

import type { ComponentType } from 'react';
import { useQuery } from '@tanstack/react-query';
import ApiKeysPanel from '@/features/projects/components/ApiKeysPanel';
import CustomDomainsPanel from '@/features/projects/components/CustomDomainsPanel';
import DatabaseAccessPanel from '@/features/projects/components/DatabaseAccessPanel';
import JwtKeysPanel from '@/features/projects/components/JwtKeysPanel';
import LogDrainsPanel from '@/features/projects/components/LogDrainsPanel';
import { PushTestPanel } from '@/features/platform/components/PushTestPanel';
import { ConsoleLogSection } from '@/features/platform/components/backend-control/ConsoleLogSection';
import { ContainerLogSection } from '@/features/platform/components/backend-control/ContainerLogSection';
import { DnsChecksSection } from '@/features/platform/components/backend-control/DnsChecksSection';
import { ProjectShellSection } from '@/features/platform/components/backend-control/ProjectShellSection';
import { RuntimeControlSection } from '@/features/platform/components/backend-control/RuntimeSection';
import { ElsewhereList } from '@/features/settings/components/ElsewhereList';
import { SettingsSection } from '@/features/settings/components/SettingsSection';
import { settingsPath } from '@/features/settings/lib/settings-index';
import { GeneralSection } from '@/features/settings/sections/GeneralSection';
import { platform } from '@/shared/lib/api';
import { joinList, originError, phoneCodePairError, splitList } from '@/shared/lib/list-values';
import { project } from '@/shared/lib/project';
import { ListInput } from '@/shared/ui/ListInput';
import { Note, SettingRow } from '@/shared/ui/Row';
import { Section } from '@/shared/ui/Section';
import SettingsForm from '@/shared/ui/SettingsForm';
import type { FieldRenderer } from '@/shared/ui/SettingsFields';

function DomainsSection() {
  return (
    <SettingsSection slug="domains" description="Serve the project's API under your own hostname.">
      <CustomDomainsPanel />
    </SettingsSection>
  );
}

function ApiKeysSection() {
  return (
    <SettingsSection slug="api-keys" description="Keys your apps send with every request, and whether the REST API requires one.">
      <ApiKeysPanel />
      <ElsewhereList
        title="See also"
        links={[
          { label: 'User API keys', where: 'Authentication › Settings', href: settingsPath('auth.apiKey') },
          { label: 'JWT signing keys', where: 'Project Settings › Access', href: '/settings/jwt-keys' },
        ]}
      />
    </SettingsSection>
  );
}

function JwtKeysSection() {
  return (
    <SettingsSection slug="jwt-keys" description="The keys that sign and verify this project's access tokens.">
      <JwtKeysPanel />
      <ElsewhereList
        title="See also"
        links={[{ label: 'Token expiry', where: 'Authentication › Sessions', href: settingsPath('auth.tokens') }]}
      />
    </SettingsSection>
  );
}

function NetworkAccessSection() {
  return (
    <SettingsSection slug="network-access" description="Who can reach this project's Postgres from outside, and whether they must use TLS.">
      <DatabaseAccessPanel />
      <ElsewhereList
        links={[
          { label: 'Postgres configuration and connection details', where: 'Database › Settings', href: settingsPath('database.sqlEditor') },
          { label: 'Connection strings', where: 'Connect', href: '/connect' },
        ]}
      />
    </SettingsSection>
  );
}

// The allowlist is one comma-separated string on the wire; edit it as chips.
// `*` is a legal entry (dev-only), so the validator permits the wildcard.
const renderCorsField: FieldRenderer = ({ field, values, setField, editable }) =>
  field.key === 'origins' ? (
    <ListInput
      id="server-cors-origins"
      mono
      disabled={!editable}
      value={splitList(String(values.origins ?? ''))}
      placeholder="https://app.example.com"
      validate={value => originError(value, { allowWildcard: true })}
      onChange={origins => setField('origins', joinList(origins))}
    />
  ) : undefined;

/**
 * The CORS_ORIGINS the project was deployed with. The form above overrides it
 * for HTTP requests; the deployment value still decides at boot, and it is the
 * only one the realtime websockets read.
 */
function DeploymentOrigins() {
  const pid = project.get();
  const configQ = useQuery({
    queryKey: ['platform-project-config', pid],
    queryFn: () => platform.projectConfig(pid!),
    enabled: !!pid,
    retry: false,
  });
  if (!configQ.data) return null;
  const origins = splitList(configQ.data.corsOrigins);
  return (
    <Section
      title="Deployment value"
      description="CORS_ORIGINS from the project's environment. It applies when nothing is saved above, it is checked at boot, and realtime websockets only ever read this one."
      bodyClassName="space-y-3"
    >
      <SettingRow label="Origins">
        <div className="flex flex-wrap justify-end gap-1.5">
          {origins.length ? origins.map(o => <span key={o} className="chip mono">{o}</span>) : <span className="text-[12px]" style={{ color: 'var(--text-mute)' }}>None</span>}
        </div>
      </SettingRow>
    </Section>
  );
}

function CorsSection() {
  return (
    <SettingsSection slug="cors" description="Browser origins allowed to call the project's API.">
      <SettingsForm
        group="server.cors"
        title="Set in the console"
        description="Replaces the deployment value below for HTTP requests. An empty list allows every origin: for development only."
        renderField={renderCorsField}
      />
      <DeploymentOrigins />
      <ElsewhereList
        title="See also"
        links={[
          { label: 'Bucket CORS rules', where: 'Storage › Bucket settings', href: '/storage?tab=buckets' },
          { label: 'Attack protection', where: 'Authentication › Attack Protection', href: settingsPath('auth.attackProtection') },
        ]}
      />
    </SettingsSection>
  );
}

function RateLimitsSection() {
  return (
    <SettingsSection slug="rate-limits" description="How many requests a client may make, across every route of the API.">
      <SettingsForm group="security.rateLimit" description="Requests per client within the window, for each scope. Changes apply live." />
      <SettingsForm group="security.rateLimitRules" />
      <ElsewhereList
        title="Product limits"
        links={[
          { label: 'Auth rate limits', where: 'Authentication › Rate Limits', href: settingsPath('auth.rateLimits') },
          { label: 'REST API limits', where: 'API Docs › Settings', href: settingsPath('api.rest') },
          { label: 'Realtime limits', where: 'Realtime › Settings', href: settingsPath('realtime.limits') },
        ]}
      />
    </SettingsSection>
  );
}

function EmailSection() {
  return (
    <SettingsSection slug="email" description="The SMTP server every email of the project goes through: confirmations, magic links, invitations, password resets.">
      <SettingsForm group="email.smtp" title="SMTP server" />
      <ElsewhereList
        links={[
          { label: 'Email templates', where: 'Authentication › Settings', href: settingsPath('email.templates') },
          { label: 'Emails per hour', where: 'Authentication › Rate Limits', href: settingsPath('auth.rateLimits') },
          { label: 'Email sign-in', where: 'Authentication › Sign In / Providers', href: settingsPath('auth.methods') },
        ]}
      />
    </SettingsSection>
  );
}

// Test numbers are one comma-separated string on the wire (phone:code pairs);
// edit them as chips so a bad pair is caught before the save round-trip.
const renderPhoneSmsField: FieldRenderer = ({ field, values, setField, editable }) =>
  field.key === 'testNumbers' ? (
    <ListInput
      id="phone-sms-test-numbers"
      mono
      disabled={!editable}
      value={splitList(String(values.testNumbers ?? ''))}
      placeholder="+15550001111:123456"
      validate={phoneCodePairError}
      onChange={pairs => setField('testNumbers', joinList(pairs))}
    />
  ) : undefined;

function SmsSection() {
  return (
    <SettingsSection slug="sms" description="The Twilio account that sends sign-in codes and phone verifications.">
      <SettingsForm group="phone.sms" title="Twilio" renderField={renderPhoneSmsField} />
      <ElsewhereList
        links={[
          { label: 'Phone sign-in', where: 'Authentication › Sign In / Providers', href: settingsPath('auth.phoneOtp') },
          { label: 'SMS per hour', where: 'Authentication › Rate Limits', href: settingsPath('auth.rateLimits') },
        ]}
      />
    </SettingsSection>
  );
}

function PushSection() {
  return (
    <SettingsSection slug="push" description="Credentials for sending push notifications to Android and iOS devices.">
      <SettingsForm group="push.fcm" title="Firebase Cloud Messaging" />
      <SettingsForm group="push.apns" title="Apple Push Notification service" />
      <PushTestPanel />
    </SettingsSection>
  );
}

function RetentionSection() {
  return (
    <SettingsSection slug="retention" description="How long the project keeps what it records, before the nightly data-retention job deletes it.">
      <SettingsForm group="data.retention" title="Operational data" />
      <SettingsForm group="logs.retention" title="Logs" />
      <SettingsForm group="realtime.retention" title="Realtime events" />
      <ElsewhereList
        links={[{ label: 'Backups kept', where: 'Database › Backups', href: settingsPath('backup.schedule') }]}
      />
    </SettingsSection>
  );
}

function LogDrainsSection() {
  return (
    <SettingsSection slug="log-drains" description="Forward the project's logs to another service as they are written.">
      <LogDrainsPanel />
      <ElsewhereList
        title="See also"
        links={[{ label: 'Log retention', where: 'Project Settings › Retention', href: settingsPath('logs.retention') }]}
      />
    </SettingsSection>
  );
}

function DiagnosticsSection() {
  const pid = project.get();
  return (
    <SettingsSection slug="diagnostics" description="The project's containers: their state, their logs, a shell, and its DNS.">
      {pid ? (
        <>
          <RuntimeControlSection pid={pid} />
          <ProjectShellSection pid={pid} />
          <DnsChecksSection pid={pid} />
          <ConsoleLogSection />
          <ContainerLogSection pid={pid} />
        </>
      ) : (
        <Note>Open a project to control its backend.</Note>
      )}
    </SettingsSection>
  );
}

/** One page per Project Settings nav entry, keyed by its slug. */
export const SETTINGS_SECTIONS: Record<string, ComponentType> = {
  general: GeneralSection,
  domains: DomainsSection,
  'api-keys': ApiKeysSection,
  'jwt-keys': JwtKeysSection,
  'network-access': NetworkAccessSection,
  cors: CorsSection,
  'rate-limits': RateLimitsSection,
  email: EmailSection,
  sms: SmsSection,
  push: PushSection,
  retention: RetentionSection,
  'log-drains': LogDrainsSection,
  diagnostics: DiagnosticsSection,
};
