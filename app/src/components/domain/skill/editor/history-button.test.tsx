import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { A_SOURCE, aSkill } from '@/test/fixtures';
import { toasts } from '@/test/toasts';
import { HistoryButton } from './history-button';

const mutate = vi.fn((_version: number, options?: { onSuccess?: () => void }) => options?.onSuccess?.());
const VERSION = {
  version: 2,
  change: 'edited' as const,
  savedAt: '2026-01-02T00:00:00.000Z',
  format: 'dir' as const,
  description: 'Old',
  body: '# Old',
  tags: [],
  files: [{ path: 'gone.md', type: 'file' as const, size: 3 }],
};
let versions = [VERSION];

vi.mock('@/lib/queries', () => ({
  useSkillVersions: () => ({ data: versions, error: null }),
  useSkillVersion: (_name: string, version: number | null) => ({
    data: version === null ? undefined : VERSION,
    error: null,
  }),
  useRestoreSkillVersion: () => ({ mutate, isPending: false }),
}));

vi.mock('@/lib/toast', async () => (await import('@/test/toasts')).mockToasts());

const SKILL = aSkill({ description: 'New', body: '# New', version: 3 });
const open = () => userEvent.click(screen.getByRole('button', { name: 'Version history' }));
const restore = () => screen.getByRole('button', { name: 'Restore' });

describe('HistoryButton', () => {
  beforeEach(() => {
    mutate.mockClear();
    versions = [VERSION];
  });

  it('shows what restoring a version changes, then restores it', async () => {
    render(<HistoryButton skill={SKILL} />);
    await open();
    expect(restore()).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: /Version 2/ }));

    const diff = screen.getByRole('region', { name: 'Version 2 against the current one' });
    expect(diff).toHaveTextContent('Removed: # New');
    expect(diff).toHaveTextContent('Added: # Old');
    expect(screen.getByRole('region', { name: /^Files of version 2/ })).toHaveTextContent('Added: gone.md');

    await userEvent.click(restore());
    expect(mutate.mock.calls[0]?.[0]).toMatchObject({ skill: { version: 3 }, version: 2 });
    expect(toasts.success).toHaveBeenCalledWith('Restored version 2');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says there is nothing to go back to', async () => {
    versions = [];
    render(<HistoryButton skill={SKILL} />);
    await open();
    expect(screen.getByText('No earlier versions')).toBeInTheDocument();
  });

  it('restores nothing to a linked skill, whose content is the repo’s', async () => {
    render(<HistoryButton skill={{ ...SKILL, source: A_SOURCE }} />);
    await open();
    await userEvent.click(screen.getByRole('button', { name: /Version 2/ }));
    expect(restore()).toBeDisabled();
    expect(screen.getByText('Unlink it from Git to restore.')).toBeInTheDocument();
  });
});
