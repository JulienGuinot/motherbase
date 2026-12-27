'use client';

import { useState } from 'react';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/shared/ui/Modal';
import { Field } from '@/shared/ui/Field';
import { WriteButton } from '@/shared/ui/WriteButton';
import type {
  CreateServerInput,
  ForeignServer,
  ImportSchemaInput,
} from '@/features/integrations/api/wrappers.api';

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isIdentifier = (value: string) => IDENTIFIER_RE.test(value);

function Footer({ onClose, onSubmit, disabled, saving, label }: {
  onClose: () => void;
  onSubmit: () => void;
  disabled: boolean;
  saving: boolean;
  label: string;
}) {
  return (
    <ModalFooter>
      <button onClick={onClose} className="btn">
        Cancel
      </button>
      <WriteButton capability="secrets.manage" onClick={onSubmit} className="btn btn-primary" disabled={disabled || saving}>
        {saving ? 'Saving…' : label}
      </WriteButton>
    </ModalFooter>
  );
}

export function CreateServerModal({ saving, onClose, onCreate }: {
  saving: boolean;
  onClose: () => void;
  onCreate: (input: CreateServerInput) => void;
}) {
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('5432');
  const [dbname, setDbname] = useState('postgres');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const complete = isIdentifier(name) && Boolean(host && dbname && user && password);

  return (
    <Modal onClose={onClose} width="560px">
      <ModalHeader
        title="Add foreign server"
        description="Another Postgres database, reached as local tables."
      />
      <ModalBody className="space-y-4">
        <Field label="Server name" required>
          <input value={name} onChange={e => setName(e.target.value)} className="input mono" placeholder="analytics_db" autoFocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-[1fr_90px_1fr]">
          <Field label="Host" required>
            <input value={host} onChange={e => setHost(e.target.value)} className="input mono" placeholder="db.example.com" />
          </Field>
          <Field label="Port">
            <input value={port} onChange={e => setPort(e.target.value)} className="input mono" />
          </Field>
          <Field label="Database" required>
            <input value={dbname} onChange={e => setDbname(e.target.value)} className="input mono" />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="User" required>
            <input value={user} onChange={e => setUser(e.target.value)} className="input mono" autoComplete="off" />
          </Field>
          <Field label="Password" required hint="Stored in the Vault as fdw_<server>.">
            <input type="password" value={password} onChange={e => setPassword(e.target.value)} className="input mono" autoComplete="new-password" />
          </Field>
        </div>
      </ModalBody>
      <Footer
        onClose={onClose}
        saving={saving}
        disabled={!complete}
        label="Create server"
        onSubmit={() =>
          onCreate({ name, wrapper: 'postgres_fdw', options: { host, port, dbname }, user, password })
        }
      />
    </Modal>
  );
}

export function CredentialsModal({ server, saving, onClose, onSave }: {
  server: ForeignServer;
  saving: boolean;
  onClose: () => void;
  onSave: (credentials: { user: string; password: string }) => void;
}) {
  const [user, setUser] = useState(server.remoteUser ?? '');
  const [password, setPassword] = useState('');
  return (
    <Modal onClose={onClose} width="460px">
      <ModalHeader title={`Credentials for ${server.name}`} description="Updates the user mapping and the Vault secret together." />
      <ModalBody className="space-y-4">
        <Field label="User">
          <input value={user} onChange={e => setUser(e.target.value)} className="input mono" autoComplete="off" />
        </Field>
        <Field label="New password">
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} className="input mono" autoComplete="new-password" />
        </Field>
      </ModalBody>
      <Footer onClose={onClose} saving={saving} disabled={!user || !password} label="Save" onSubmit={() => onSave({ user, password })} />
    </Modal>
  );
}

export function ImportSchemaModal({ server, saving, onClose, onImport }: {
  server: ForeignServer;
  saving: boolean;
  onClose: () => void;
  onImport: (input: ImportSchemaInput) => void;
}) {
  const [remoteSchema, setRemoteSchema] = useState('public');
  const [localSchema, setLocalSchema] = useState(server.name);
  const [tables, setTables] = useState('');
  const limitTo = tables.split(',').map(t => t.trim()).filter(Boolean);
  const valid = isIdentifier(remoteSchema) && isIdentifier(localSchema) && limitTo.every(isIdentifier);

  return (
    <Modal onClose={onClose} width="520px">
      <ModalHeader title={`Import from ${server.name}`} description="IMPORT FOREIGN SCHEMA: one local foreign table per remote table." />
      <ModalBody className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Remote schema">
            <input value={remoteSchema} onChange={e => setRemoteSchema(e.target.value)} className="input mono" />
          </Field>
          <Field
            label="Into local schema"
            hint={localSchema === 'public' ? 'Foreign tables cannot have RLS; a separate schema keeps them off the API.' : undefined}
          >
            <input value={localSchema} onChange={e => setLocalSchema(e.target.value)} className="input mono" />
          </Field>
        </div>
        <Field label="Only these tables" hint="Comma-separated. Empty imports every table in the remote schema.">
          <input value={tables} onChange={e => setTables(e.target.value)} className="input mono" placeholder="orders, customers" />
        </Field>
      </ModalBody>
      <Footer
        onClose={onClose}
        saving={saving}
        disabled={!valid}
        label="Import"
        onSubmit={() => onImport({ remoteSchema, localSchema, tables: limitTo.length ? limitTo : undefined })}
      />
    </Modal>
  );
}
