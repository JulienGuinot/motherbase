import { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/shared/lib/api';
import { auth } from '@/shared/lib/auth';
import { getErrorMessage } from '@/shared/lib/errors';
import { activeOrg } from '@/shared/lib/org';
import { useToast } from '@/shared/lib/toast';

/**
 * The one way to sign out. Only the server can end the session, since its cookie
 * is out of this page's reach: when that fails the operator is told and stays
 * signed in, rather than walking away from a session that is still open. Clearing only the token left the previous
 * operator's cached queries in memory and their org id in localStorage, both
 * of which the next sign-in on this browser would pick up.
 */
export function useSignOut() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  return useCallback(async () => {
    try {
      await api.post('/auth/sign-out', {});
    } catch (error) {
      toast.push({ kind: 'error', title: 'Could not sign out', message: getErrorMessage(error) });
      return;
    }
    auth.clear();
    queryClient.clear();
    activeOrg.set(null);
    router.push('/login');
  }, [queryClient, router, toast]);
}
