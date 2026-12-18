import type { ReactNode } from 'react';
import { settingsPanel } from '@/shared/lib/nav';
import { SubPage } from '@/shared/ui/SubPage';

/**
 * Frame of one Project Settings page. Title and eyebrow come from the nav
 * entry, so the page, the panel and the search never name a section two ways.
 */
export function SettingsSection({
  slug,
  description,
  actions,
  children,
}: {
  slug: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const item = settingsPanel.items.find(i => i.to === slug);
  return (
    <SubPage width="form" eyebrow={item?.group} title={item?.label ?? slug} description={description} actions={actions}>
      {children}
    </SubPage>
  );
}
