'use client';

import { ElsewhereList } from '@/features/settings/components/ElsewhereList';
import { useLegacySettingsRedirect } from '@/features/settings/hooks/useLegacySettingsRedirect';
import { settingsPath } from '@/features/settings/lib/settings-index';
import SettingsForm from '@/shared/ui/SettingsForm';
import { SubPage } from '@/shared/ui/SubPage';

/**
 * Auth-wide policy that has no page of its own in the Authentication nav. The
 * delivery transports auth sends through (SMTP, Twilio) are Project Settings,
 * since push and other products send through them too; session policy sits
 * with the session list.
 */
export default function AuthSettings() {
  // `/auth/settings#email.smtp` and friends predate the move.
  useLegacySettingsRedirect('/auth/settings');

  return (
    <SubPage width="form" title="Settings" description="Sign-up policy, personal API keys and the emails auth sends.">
      <SettingsForm group="auth.signup" description="Who can register, and what their password must meet. Applies immediately." />
      <SettingsForm
        group="auth.apiKey"
        description="Lets each user mint personal API keys through the auth API. Not the project's keys, which are under Project Settings › API keys."
      />
      <SettingsForm group="email.templates" />
      <ElsewhereList
        links={[
          { label: 'SMTP server', where: 'Project Settings › Email', href: settingsPath('email.smtp') },
          { label: 'Twilio', where: 'Project Settings › SMS', href: settingsPath('phone.sms') },
          { label: 'Session policy and token expiry', where: 'Authentication › Sessions', href: settingsPath('auth.tokens') },
        ]}
      />
    </SubPage>
  );
}
