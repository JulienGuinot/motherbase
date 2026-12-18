'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { legacySettingsTarget } from '@/features/settings/lib/settings-index';
import { projectPath } from '@/shared/lib/project';
import { RouteLoading } from '@/shared/ui/RouteLoading';

/**
 * `/settings` has no page of its own: it opens General, or, for an old
 * `/settings#key` link from before each section had its own URL, the page
 * that holds that form now.
 */
export default function SettingsIndex() {
  const router = useRouter();
  useEffect(() => {
    router.replace(projectPath(legacySettingsTarget(window.location.hash) ?? '/settings/general'));
  }, [router]);
  return <RouteLoading />;
}
