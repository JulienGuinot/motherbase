'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { legacySettingsTarget } from '@/features/settings/lib/settings-index';
import { projectPath } from '@/shared/lib/project';

/**
 * Follows an old `#key` link to the page that holds that form now. Runs once
 * after mount: the hash is browser-only, so reading it during render would
 * make server and client markup differ. A hash for a form on this very page
 * is left alone, and the browser scrolls to it.
 */
export function useLegacySettingsRedirect(currentPath: string) {
  const router = useRouter();
  useEffect(() => {
    const target = legacySettingsTarget(window.location.hash);
    if (!target) return;
    const [path] = target.split(/[?#]/);
    if (path === currentPath) return;
    router.replace(projectPath(target));
  }, [currentPath, router]);
}
