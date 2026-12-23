'use client';

import { useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { getErrorMessage } from '@/shared/lib/errors';
import { SECRET_SENTINEL, sendTestEmail, sendTestSms, type MaskedSettings } from '@/shared/lib/settings';
import { useSettingsGroup } from '@/shared/hooks/useSettingsGroup';
import { useToast } from '@/shared/lib/toast';
import { requiredSettingsCapability, useProjectCapability } from '@/features/platform/hooks/usePlatformAccess';
import { SettingsAccessNotice } from '@/shared/ui/SettingsAccessNotice';
import SettingsFields, { type FieldRenderer } from '@/shared/ui/SettingsFields';
import { confirmDialog, promptDialog } from '@/shared/ui/ConfirmDialog';
import { Badge } from '@/shared/ui/Badge';
import { SettingRow } from '@/shared/ui/Row';
import { useSaveBarEntry } from '@/shared/ui/SaveBar';
import { Section } from '@/shared/ui/Section';
import { Skeleton } from '@/shared/ui/Skeleton';

/** Rendered under the group's fields, with the editor's live state. Used
 *  where an action has to act on what is on screen rather than on what is
 *  saved: the AI assistant's "Test connection" tests the key being typed. */
export type SettingsExtraRenderer = (ctx: {
  values: Record<string, unknown>;
  dirty: boolean;
  editable: boolean;
}) => ReactNode;

/** A delivery transport's "send me one" action, run against the saved settings. */
interface DeliveryTest {
  label: string;
  hint: string;
  prompt: { title: string; description: string; placeholder: string; type: 'email' | 'tel' };
  send: (to: string) => Promise<{ ms: number }>;
}

const DELIVERY_TESTS: Record<string, DeliveryTest> = {
  'email.smtp': {
    label: 'Test email',
    hint: 'Sends one message with the saved SMTP settings.',
    prompt: { title: 'Send a test email', description: 'Uses the saved SMTP settings.', placeholder: 'you@example.com', type: 'email' },
    send: sendTestEmail,
  },
  'phone.sms': {
    label: 'Test SMS',
    hint: 'Sends one message with the saved Twilio settings.',
    prompt: { title: 'Send a test SMS', description: 'Uses the saved Twilio settings.', placeholder: '+15551234567', type: 'tel' },
    send: sendTestSms,
  },
};

/**
 * The card title for a group. Registry labels carry their domain ("Security ·
 * CORS", "Auth · Passkey") so they read alone in an index; on a page that is
 * already about that domain the prefix is noise.
 */
export function groupTitle(label: string): string {
  const parts = label.split(' · ');
  return parts[parts.length - 1];
}

export interface SettingsFormProps {
  group: string;
  /** Replaces the card title derived from the group's label. */
  title?: string;
  /** Replaces the group's own description under the title. */
  description?: ReactNode;
  onSaved?: () => void;
  /** Replaces the generic control for a field. Return undefined to keep it.
   *  Used where a group needs live data the schema cannot describe. The AI
   *  model picker fetches its options from the provider. */
  renderField?: FieldRenderer;
  renderExtra?: SettingsExtraRenderer;
}

/**
 * One settings group as a card. It has no save button of its own: it reports
 * its changes to the page save bar (shared/ui/SaveBar), which saves every
 * changed group on the page in one go.
 */
export default function SettingsForm(props: SettingsFormProps) {
  // The group key is the card's anchor: `settingsPath` links to a page holding
  // several groups as `#group`, and the browser scrolls to it.
  return (
    <div id={props.group} className="scroll-mt-6">
      <GroupLoader {...props} />
    </div>
  );
}

function GroupLoader({ group, title, description, onSaved, renderField, renderExtra }: SettingsFormProps) {
  const { query, save, reset } = useSettingsGroup(group);
  // Writes that landed. Counted after the mutation resolves, by which time its
  // response is already in the cache.
  const [writes, setWrites] = useState(0);

  if (query.isPending) {
    return <Skeleton className="rounded-lg" style={{ height: 220 }} />;
  }

  if (query.isError) {
    return (
      <Section title={title}>
        <p className="text-[12px]" style={{ color: 'var(--red)' }}>
          {getErrorMessage(query.error, 'These settings could not be loaded')}
        </p>
        <button className="btn mt-3" onClick={() => void query.refetch()}>Try again</button>
      </Section>
    );
  }

  const data = query.data;
  // The editor's state is seeded from the loaded group, so it is re-keyed
  // rather than synced: a save or a reset returns fresh values and remounts
  // the form on them. A plain background refetch does not remount it, so it
  // can never wipe what the operator is halfway through typing.
  // Keyed on writes that succeeded, not on `submittedAt`: that changes when a
  // save starts, which would remount the form on the old values and show them
  // as saved.
  const version = `${data.group}:${data.source}:${writes}`;

  return (
    <GroupEditor
      key={version}
      data={data}
      title={title ?? groupTitle(data.label)}
      description={description ?? data.description}
      deliveryTest={DELIVERY_TESTS[group]}
      renderField={renderField}
      renderExtra={renderExtra}
      saveError={save.error}
      resetting={reset.isPending}
      onSave={async values => {
        await save.mutateAsync(values);
        setWrites(n => n + 1);
        onSaved?.();
      }}
      onDiscard={() => save.reset()}
      onReset={async () => {
        await reset.mutateAsync();
        setWrites(n => n + 1);
        onSaved?.();
      }}
    />
  );
}

/** Blank every secret: leaving one blank preserves the stored value. */
function initialValues(data: MaskedSettings): Record<string, unknown> {
  const values: Record<string, unknown> = { ...data.values };
  for (const field of data.fields) if (field.secret) values[field.key] = '';
  return values;
}

function GroupEditor({
  data,
  title,
  description,
  deliveryTest,
  renderField,
  renderExtra,
  saveError,
  resetting,
  onSave,
  onDiscard,
  onReset,
}: {
  data: MaskedSettings;
  title: string;
  description?: ReactNode;
  deliveryTest?: DeliveryTest;
  renderField?: FieldRenderer;
  renderExtra?: SettingsExtraRenderer;
  saveError: unknown;
  resetting: boolean;
  onSave: (values: Record<string, unknown>) => Promise<void>;
  onDiscard: () => void;
  onReset: () => Promise<void>;
}): ReactNode {
  const toast = useToast();
  const [values, setValues] = useState(() => initialValues(data));
  const [initial] = useState(() => initialValues(data));
  // Bumped by Discard to remount the fields: JSON editors hold their own text.
  const [revision, setRevision] = useState(0);
  const [storedSecrets] = useState(
    () => new Set(data.fields.filter(f => f.secret && data.values[f.key] === SECRET_SENTINEL).map(f => f.key)),
  );
  const [jsonErr, setJsonErr] = useState<Record<string, string>>({});
  const { editable, pending: accessPending } = useProjectCapability(
    requiredSettingsCapability(data.fields),
  );

  const hasJsonError = Object.values(jsonErr).some(Boolean);
  const dirty = editable && JSON.stringify(values) !== JSON.stringify(initial);

  const testDelivery = useMutation({
    mutationFn: (to: string) => deliveryTest!.send(to),
    onSuccess: (r, to) => toast.push({ kind: 'success', title: `Test sent to ${to}`, message: `${r.ms}ms` }),
    onError: (e: unknown) =>
      toast.push({ kind: 'error', title: 'Test failed', message: getErrorMessage(e) }),
  });

  useSaveBarEntry({
    id: `settings:${data.group}`,
    label: title,
    dirty,
    invalid: hasJsonError,
    save: () => {
      const payload: Record<string, unknown> = { ...values };
      // Untouched secret (blank) ⇒ send sentinel so the server keeps the stored value.
      for (const f of data.fields) if (f.secret && !payload[f.key]) payload[f.key] = SECRET_SENTINEL;
      return onSave(payload);
    },
    cancel: () => {
      setValues(initial);
      setJsonErr({});
      setRevision(r => r + 1);
      onDiscard();
    },
  });

  async function confirmReset() {
    const confirmed = await confirmDialog({
      title: `Reset "${title}" to .env?`,
      description: 'The values saved in the console are deleted and the environment values apply again.',
      confirmLabel: 'Reset to .env',
      tone: 'danger',
    });
    if (confirmed) void onReset();
  }

  async function sendTest() {
    if (!deliveryTest) return;
    const to = await promptDialog({ ...deliveryTest.prompt, confirmLabel: 'Send' });
    if (to) testDelivery.mutate(to);
  }

  // Where the values come from: the project's .env, or a console override of it.
  const source = data.source === 'db' ? (
    <>
      <span title="Saved in the console. These values override the project's .env.">
        <Badge tone="info" dot>Console</Badge>
      </span>
      <button
        type="button"
        className="btn btn-ghost"
        onClick={() => void confirmReset()}
        disabled={!editable || resetting}
        title="Delete the console values and fall back to .env"
      >
        {resetting ? 'Resetting…' : 'Reset to .env'}
      </button>
    </>
  ) : (
    <span title="Nothing saved in the console yet: the project's .env applies.">
      <Badge>.env</Badge>
    </span>
  );

  return (
    <Section title={title} description={description} actions={source}>
      <SettingsFields
        key={revision}
        fields={data.fields}
        values={values}
        setField={(key: string, value: unknown) => setValues(s => ({ ...s, [key]: value }))}
        editable={editable}
        jsonErr={jsonErr}
        setJsonErr={setJsonErr}
        renderField={renderField}
        storedSecrets={storedSecrets}
      />
      {deliveryTest && (
        <div className="mt-4 border-t hairline pt-4">
          <SettingRow label={deliveryTest.label} hint={dirty ? 'Save first: the test uses the saved settings.' : deliveryTest.hint}>
            <button
              className="btn"
              onClick={() => void sendTest()}
              disabled={!editable || dirty || testDelivery.isPending}
            >
              <Send size={12} /> {testDelivery.isPending ? 'Sending…' : 'Send test'}
            </button>
          </SettingRow>
        </div>
      )}
      {saveError != null && (
        <p role="alert" className="mt-4 text-[12px]" style={{ color: 'var(--red)' }}>
          Not saved: {getErrorMessage(saveError)}
        </p>
      )}
      <SettingsAccessNotice editable={editable} pending={accessPending} />
      {renderExtra?.({ values, dirty, editable })}
    </Section>
  );
}
