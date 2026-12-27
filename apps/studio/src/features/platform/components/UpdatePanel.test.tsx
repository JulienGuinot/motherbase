import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UpdatePanel } from './UpdatePanel';
import { platform } from '@/shared/lib/api';

vi.mock('@/shared/lib/api', () => ({ platform: { version: vi.fn() } }));

// CodeBlock renders its body through `next/dynamic({ ssr: false })`, which never
// resolves under jsdom: the panel would only ever show the loading shimmer here.
// The commands are what this test is about, so render them plainly.
vi.mock('@/shared/ui/CodeBlock', () => ({
  CodeBlock: ({ value }: { value: string }) => <pre>{value}</pre>,
}));

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <UpdatePanel />
    </QueryClientProvider>,
  );
}

describe('UpdatePanel', () => {
  it('gives the one command that updates the server when a release is out', async () => {
    vi.mocked(platform.version).mockResolvedValue({ current: '1.0.0', latest: '1.1.0', updateAvailable: true, configured: true, checkedAt: '' });
    renderPanel();
    expect(await screen.findByText('./deploy/update.sh')).toBeInTheDocument();
  });

  it('gives no command when up to date', async () => {
    vi.mocked(platform.version).mockResolvedValue({ current: '1.1.0', latest: '1.1.0', updateAvailable: false, configured: true, checkedAt: '' });
    renderPanel();
    expect(await screen.findByText(/up to date/i)).toBeInTheDocument();
    expect(screen.queryByText('./deploy/update.sh')).toBeNull();
  });
});
