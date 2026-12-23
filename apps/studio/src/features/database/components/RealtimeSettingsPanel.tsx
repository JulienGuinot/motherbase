import SettingsForm from '@/shared/ui/SettingsForm';
import { SettingsPointer } from '@/features/settings/components/SettingsPointer';
import { settingsPath } from '@/features/settings/lib/settings-index';

/** Subscribe-time constraints. How long events are kept is under Project Settings › Retention. */
export function RealtimeSettingsPanel() {
  return (
    <div className="space-y-6">
      <SettingsForm
        group="realtime.limits"
        description="Checked when a client subscribes. With private channels only, every channel is authorized by the policies in the Policies tab."
      />
      <SettingsPointer href={settingsPath('realtime.retention')} action="Change in Project Settings › Retention">
        How long delivered and failed events are kept is set with the project&apos;s other retention rules.
      </SettingsPointer>
    </div>
  );
}
