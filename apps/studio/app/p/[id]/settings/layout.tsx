'use client';

import type { ReactNode } from 'react';
import { SettingsLayout } from '@/features/settings/components/SettingsLayout';

export default function SettingsProductLayout({ children }: { children: ReactNode }) {
  return <SettingsLayout>{children}</SettingsLayout>;
}
