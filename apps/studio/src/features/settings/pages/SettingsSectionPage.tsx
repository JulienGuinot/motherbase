'use client';

import NotFound from '@/shell/NotFound';
import { useRouteParam } from '@/shared/hooks/useRouteParam';
import { SETTINGS_SECTIONS } from '@/features/settings/sections';

/** One Project Settings page, picked by the `[section]` segment. */
export default function SettingsSectionPage() {
  const slug = useRouteParam('section') ?? '';
  const Section = SETTINGS_SECTIONS[slug];
  return Section ? <Section /> : <NotFound />;
}
