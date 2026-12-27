import { api } from '@/shared/lib/api';

/** The Console's own outgoing mail. The password is write-only. */
export interface ConsoleMail {
  configured: boolean;
  host: string;
  port: number;
  username: string;
  from: string;
  updatedAt: string | null;
}

export interface ConsoleMailInput {
  host: string;
  port: string;
  username: string;
  /** Blank keeps the stored one. */
  password: string;
  from: string;
}

export const consoleMailApi = {
  get: () => api.get('/platform/mail').then(r => r.data.data as ConsoleMail),
  save: (body: ConsoleMailInput) => api.put('/platform/mail', body).then(r => r.data.data as ConsoleMail),
  clear: () => api.delete('/platform/mail').then(r => r.data.data as ConsoleMail),
  test: () => api.post('/platform/mail/test').then(r => r.data.data as { to: string }),
};
