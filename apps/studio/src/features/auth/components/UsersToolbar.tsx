'use client';

import { Download } from 'lucide-react';
import { SearchField } from '@/shared/ui/SearchField';
import { Segmented } from '@/features/auth/components/Segmented';
import type { AccountFilter, RoleFilter, VerifFilter } from '@/features/auth/types';
import type { UserFilters } from '@/features/auth/hooks/useUserFilters';

/** Search box and the two facets above the users table. */
export function UsersToolbar({ filters, onExport }: { filters: UserFilters; onExport: () => void }) {
  return (
    <div className="card flex flex-wrap items-center gap-3 p-3">
      <SearchField value={filters.query} onChange={filters.setQuery} label="Search users" placeholder="Search users…" />

      <Segmented
        label="Role"
        value={filters.role}
        onChange={v => filters.setRole(v as RoleFilter)}
        options={[{ v: 'all', l: 'All' }, { v: 'ADMIN', l: 'Admin' }, { v: 'USER', l: 'User' }]}
      />
      <Segmented
        label="Email"
        value={filters.verification}
        onChange={v => filters.setVerification(v as VerifFilter)}
        options={[{ v: 'all', l: 'All' }, { v: 'verified', l: 'Verified' }, { v: 'unverified', l: 'Unverified' }]}
      />
      <Segmented
        label="Account"
        value={filters.account}
        onChange={v => filters.setAccount(v as AccountFilter)}
        options={[{ v: 'all', l: 'All' }, { v: 'permanent', l: 'Permanent' }, { v: 'anonymous', l: 'Anonymous' }]}
      />

      <button onClick={onExport} className="btn">
        <Download size={12} /> Export
      </button>
    </div>
  );
}
