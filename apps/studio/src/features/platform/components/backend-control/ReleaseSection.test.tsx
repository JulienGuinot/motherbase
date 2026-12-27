import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReleaseSection } from './ReleaseSection';
import { platform } from '@/shared/lib/api';

vi.mock('@/shared/lib/api', () => ({ platform: { projectRelease: vi.fn(), update: vi.fn(), rollback: vi.fn() } }));
vi.mock('@/shared/lib/toast', () => ({ useToast: () => ({ push: vi.fn() }) }));

const v = (version: string) => ({ version, image: `motherbase-api:${version}-abc` });
const release = {
  current: v('1.5.0'), target: v('1.6.0'), managed: true, updateAvailable: true, previous: null,
  status: 'idle', step: null, error: null, backup: null, at: null,
};

function show(patch: Record<string, unknown>) {
  vi.mocked(platform.projectRelease).mockResolvedValue({ ...release, ...patch } as never);
  render(<QueryClientProvider client={new QueryClient()}><ReleaseSection pid="shop" /></QueryClientProvider>);
}

describe('ReleaseSection', () => {
  it('offers the server release, and no way back when there is none', async () => {
    show({});
    expect(await screen.findByRole('button', { name: /update/i })).toBeEnabled();
    expect(screen.getByText(/This server has v1.6.0/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /go back/i })).toBeNull();
  });

  it('says where an update is, and lets nothing else start', async () => {
    show({ status: 'running', step: 'backup', previous: v('1.4.0') });
    expect(await screen.findByRole('status')).toHaveTextContent('Backing up');
    expect(screen.getByRole('button', { name: /update/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /go back/i })).toBeDisabled();
  });

  it('shows why an update failed', async () => {
    show({ status: 'failed', error: 'The update failed and was undone' });
    expect(await screen.findByRole('alert')).toHaveTextContent('was undone');
  });
});
