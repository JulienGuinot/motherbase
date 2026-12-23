'use client';

import { useState, type ReactNode } from 'react';
import ProductLayout from '@/shell/ProductLayout';
import { SettingsSearch } from '@/features/settings/components/SettingsSearch';

/** Project Settings: the product panel, with the settings search at its top. */
export function SettingsLayout({ children }: { children: ReactNode }) {
  const [query, setQuery] = useState('');
  return (
    <ProductLayout
      productKey="settings"
      panelTop={<SettingsSearch query={query} onQueryChange={setQuery} />}
      panelReplaced={query.trim() !== ''}
    >
      {children}
    </ProductLayout>
  );
}
