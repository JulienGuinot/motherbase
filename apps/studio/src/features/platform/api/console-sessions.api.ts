import { api } from '@/shared/lib/api';

export interface ConsoleSession {
  id: string;
  /** The session this browser is using. */
  current: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export const consoleSessionsApi = {
  list: () => api.get('/platform/account/sessions').then(r => r.data.data.sessions as ConsoleSession[]),
  revoke: (id: string) => api.delete(`/platform/account/sessions/${id}`),
  revokeOthers: () => api.delete('/platform/account/sessions'),
};
