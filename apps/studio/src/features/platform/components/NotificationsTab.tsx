'use client';

import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Save, Send, Trash2 } from 'lucide-react';
import { consoleMailApi, type ConsoleMail, type ConsoleMailInput } from '@/features/platform/api/notifications.api';
import { platform } from '@/shared/lib/api';
import { getErrorMessage } from '@/shared/lib/errors';
import { useToast } from '@/shared/lib/toast';
import { confirmDialog } from '@/shared/ui/ConfirmDialog';
import { SettingRow } from '@/shared/ui/Row';
import { Section } from '@/shared/ui/Section';

const MAIL_KEY = ['console-mail'] as const;
const SETTINGS_KEY = ['platform-settings'] as const;

interface FieldDef<K extends string> {
  key: K;
  label: string;
  hint: string;
  placeholder?: string;
  type?: 'password' | 'number';
}

const ALERT_FIELDS: FieldDef<string>[] = [
  { key: 'alertEmails', label: 'Email', hint: 'Separate several addresses with a comma. Needs the mail server below.', placeholder: 'The admin email' },
  { key: 'alertWebhookUrl', label: 'Webhook', hint: 'Discord, Slack, or any URL taking a JSON POST.', placeholder: 'https://discord.com/api/webhooks/…' },
  { key: 'alertDiskThreshold', label: 'Disk threshold (%)', hint: 'Of the server disk.', placeholder: '90', type: 'number' },
  { key: 'alertCpuThreshold', label: 'CPU threshold (%)', hint: 'Of the project\'s limit, for two minutes.', placeholder: '85', type: 'number' },
  { key: 'alertMemThreshold', label: 'Memory threshold (%)', hint: 'Of the project\'s limit, for two minutes.', placeholder: '85', type: 'number' },
];

const MAIL_FIELDS: FieldDef<keyof ConsoleMailInput>[] = [
  { key: 'host', label: 'SMTP server', hint: 'As your mail provider names it.', placeholder: 'smtp.resend.com' },
  { key: 'port', label: 'Port', hint: '465 connects with TLS, any other upgrades with STARTTLS.', type: 'number' },
  { key: 'username', label: 'Username', hint: 'Blank when the server asks for none.' },
  { key: 'password', label: 'Password', hint: 'Stored encrypted, never shown again.', type: 'password' },
  { key: 'from', label: 'Sender', hint: 'An address this server may send from.', placeholder: 'Motherbase <console@example.com>' },
];

/** Org > Settings > Notifications: what the operator is told, and how the Console sends mail. */
export function NotificationsTab() {
  const mail = useQuery({ queryKey: MAIL_KEY, queryFn: consoleMailApi.get });
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: platform.settings });
  if (mail.isPending || settings.isPending) return <div className="card h-64 shimmer" />;
  const error = mail.error ?? settings.error;
  if (error || !mail.data || !settings.data) {
    return (
      <p className="text-[13px]" style={{ color: 'var(--danger)' }}>
        {getErrorMessage(error, 'Notification settings could not be loaded')}
      </p>
    );
  }
  return (
    <div className="space-y-6">
      <AlertsForm settings={settings.data} mailConfigured={mail.data.configured} />
      {/* Re-keyed on save, like the Backups tab: fresh values without an effect. */}
      <MailForm key={mail.data.updatedAt ?? 'none'} mail={mail.data} />
    </div>
  );
}

function AlertsForm({ settings, mailConfigured }: { settings: Record<string, string>; mailConfigured: boolean }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const value = (key: string) => edits[key] ?? settings[key] ?? '';
  const dirty = ALERT_FIELDS.some(field => value(field.key) !== (settings[field.key] ?? ''));
  const reachable = mailConfigured || Boolean(settings.alertWebhookUrl);

  const save = useMutation({
    mutationFn: () => platform.updateSettings(Object.fromEntries(ALERT_FIELDS.map(field => [field.key, value(field.key)]))),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['platform-metrics'] });
      setEdits({});
      toast.push({ kind: 'success', title: 'Alerts saved' });
    },
    onError: error => toast.push({ kind: 'error', title: 'Not saved', message: getErrorMessage(error) }),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <form onSubmit={submit}>
      <Section
        title="Alerts"
        description="Sent when a project stops answering, a backup or a scheduled job fails, the server disk fills up, or a project reaches its limits. Once when it starts, every day while it lasts, and once when it is over."
        actions={<span className="chip">{reachable ? 'on' : 'off: nowhere to send them'}</span>}
        bodyClassName="space-y-3"
        footer={
          <button type="submit" disabled={!dirty || save.isPending} className="btn btn-primary">
            <Save size={12} /> {save.isPending ? 'Saving…' : 'Save alerts'}
          </button>
        }
      >
        <Fields fields={ALERT_FIELDS} value={value} onChange={(key, next) => setEdits(current => ({ ...current, [key]: next }))} />
      </Section>
    </form>
  );
}

function MailForm({ mail }: { mail: ConsoleMail }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<ConsoleMailInput>({
    host: mail.host, port: String(mail.port), username: mail.username, password: '', from: mail.from,
  });
  const fail = (title: string) => (error: unknown) => toast.push({ kind: 'error', title, message: getErrorMessage(error) });
  const show = (next: ConsoleMail, title: string) => {
    queryClient.setQueryData(MAIL_KEY, next);
    toast.push({ kind: 'success', title });
  };

  const save = useMutation({
    mutationFn: () => consoleMailApi.save(form),
    onSuccess: next => show(next, 'Mail server saved'),
    onError: fail('Not saved'),
  });
  const clear = useMutation({
    mutationFn: consoleMailApi.clear,
    onSuccess: next => show(next, 'Mail server removed'),
    onError: fail('Not removed'),
  });
  const test = useMutation({
    mutationFn: consoleMailApi.test,
    onSuccess: ({ to }) => toast.push({ kind: 'success', title: 'Test email sent', message: to }),
    onError: fail('Test email not sent'),
  });
  const busy = save.isPending || clear.isPending || test.isPending;

  async function confirmClear() {
    const confirmed = await confirmDialog({
      title: 'Remove the mail server?',
      description: 'The Console stops sending alerts, invitations and password resets by email.',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    if (confirmed) clear.mutate();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <form onSubmit={submit}>
      <Section
        title="Mail server"
        description="How the Console itself sends mail: alerts, invitations and password resets. Each project mails its own users with its own settings."
        actions={<span className="chip">{mail.configured ? 'configured' : 'not configured'}</span>}
        bodyClassName="space-y-3"
        footer={
          <>
            {mail.configured && (
              <>
                <button type="button" className="btn mr-auto" onClick={() => void confirmClear()} disabled={busy}>
                  <Trash2 size={13} /> Remove
                </button>
                <button type="button" className="btn" onClick={() => test.mutate()} disabled={busy}>
                  <Send size={12} /> {test.isPending ? 'Sending…' : 'Send me a test'}
                </button>
              </>
            )}
            <button type="submit" disabled={busy || !form.host || !form.from} className="btn btn-primary">
              <Save size={12} /> {save.isPending ? 'Connecting…' : 'Save mail server'}
            </button>
          </>
        }
      >
        <Fields
          fields={MAIL_FIELDS.map(field => (field.key === 'password' && mail.configured ? { ...field, placeholder: '••••••••••••••••' } : field))}
          value={key => form[key]}
          onChange={(key, next) => setForm(current => ({ ...current, [key]: next }))}
        />
      </Section>
    </form>
  );
}

function Fields<K extends string>({ fields, value, onChange }: {
  fields: FieldDef<K>[];
  value: (key: K) => string;
  onChange: (key: K, next: string) => void;
}) {
  return fields.map(field => (
    <SettingRow key={field.key} label={field.label} hint={field.hint}>
      <div className="w-full sm:w-72">
        <input
          type={field.type ?? 'text'}
          min={field.type === 'number' ? 1 : undefined}
          autoComplete={field.type === 'password' ? 'new-password' : 'off'}
          value={value(field.key)}
          onChange={event => onChange(field.key, event.target.value)}
          placeholder={field.placeholder}
          className="input"
          aria-label={field.label}
        />
      </div>
    </SettingRow>
  ));
}
