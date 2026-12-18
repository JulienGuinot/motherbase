import type React from 'react';
import { Moon, Sun, Monitor, Trash2 } from 'lucide-react';
import { usePlatformMe } from '@/features/platform/hooks/usePlatformAccess';
import { usePreferences } from '@/shared/lib/theme';
import { useToast } from '@/shared/lib/toast';
import { Section } from '@/shared/ui/Section';
import { SettingRow } from '@/shared/ui/Row';
import { SkeletonList } from '@/shared/ui/Skeleton';

// The operator's own profile and console preferences. They used to sit under
// a project's Settings › General, which read as if they were the project's.

function PreferenceOption({ active, onClick, icon: Icon, label }: { active: boolean; onClick: () => void; icon?: React.ComponentType<{ size?: number }>; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="flex items-center gap-2 px-3 py-1.5 text-[11px]"
      style={{
        background: active ? 'var(--accent-soft)' : 'transparent',
        color: active ? 'var(--text)' : 'var(--text-mute)',
      }}
    >
      {Icon && <Icon size={12} />} {label}
    </button>
  );
}

function Choice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex overflow-hidden rounded-md border hairline-strong" style={{ background: 'var(--surface-2)' }}>
      {children}
    </div>
  );
}

/** Email, role and id of the signed-in operator. */
export function ProfileSection() {
  // The console operator, not the project's admin session: through the console
  // proxy that one is the service identity, with no email and id "platform".
  const sessionQ = usePlatformMe();
  return (
    <Section bodyClassName="space-y-3" title="Profile">
      {sessionQ.data ? (
        <>
          <SettingRow label="Email"><span className="text-[12px]">{sessionQ.data.email}</span></SettingRow>
          <SettingRow label="Role"><span className="chip" style={{ color: 'var(--accent)' }}>{sessionQ.data.role}</span></SettingRow>
          <SettingRow label="User ID"><span className="mono text-[11px] break-all">{sessionQ.data.id}</span></SettingRow>
        </>
      ) : (
        <SkeletonList rows={3} height={24} />
      )}
    </Section>
  );
}

/** Theme, density, motion, and a way back to the defaults. Stored in this browser. */
export function AppearanceSection() {
  const { theme, density, animations, setTheme, setDensity, setAnimations, resetPreferences } = usePreferences();
  const toast = useToast();

  return (
    <Section bodyClassName="space-y-3" title="Appearance" description="Stored in this browser only.">
      <SettingRow label="Theme" hint="Follow the device theme or choose a fixed appearance.">
        <Choice>
          <PreferenceOption active={theme === 'dark'} onClick={() => setTheme('dark')} icon={Moon} label="Dark" />
          <PreferenceOption active={theme === 'light'} onClick={() => setTheme('light')} icon={Sun} label="Light" />
          <PreferenceOption active={theme === 'system'} onClick={() => setTheme('system')} icon={Monitor} label="System" />
        </Choice>
      </SettingRow>
      <SettingRow label="Interface density" hint="Adjust controls and data tables across the console.">
        <Choice>
          <PreferenceOption active={density === 'comfortable'} onClick={() => setDensity('comfortable')} label="Comfortable" />
          <PreferenceOption active={density === 'compact'} onClick={() => setDensity('compact')} label="Compact" />
        </Choice>
      </SettingRow>
      <SettingRow label="Animations" hint="Disable motion while keeping every interaction available.">
        <Choice>
          <PreferenceOption active={animations === 'on'} onClick={() => setAnimations('on')} label="On" />
          <PreferenceOption active={animations === 'off'} onClick={() => setAnimations('off')} label="Off" />
        </Choice>
      </SettingRow>
      <SettingRow label="Reset console preferences" hint="Appearance, navigation, schema, editor history, alerts and onboarding.">
        <button
          onClick={() => {
            resetPreferences();
            toast.push({ kind: 'success', title: 'Console preferences reset' });
            setTimeout(() => location.reload(), 400);
          }}
          className="btn"
          style={{ color: 'var(--red)' }}
        >
          <Trash2 size={12} /> Reset preferences
        </button>
      </SettingRow>
    </Section>
  );
}
