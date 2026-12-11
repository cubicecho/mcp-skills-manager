import type { BackupReport } from '@mcp-skills/shared';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toasts } from '@/test/toasts';
import { BackupDialog } from './backup-dialog';

const exportBackup = vi.fn();
const mutate = vi.fn();

vi.mock('@/lib/api', () => ({ exportBackup: (...args: unknown[]) => exportBackup(...args) }));
vi.mock('@/lib/queries', () => ({
  useImportBackup: () => ({ mutate, isPending: false }),
}));
vi.mock('@/lib/toast', async () => (await import('@/test/toasts')).mockToasts());
// jsdom's `File` cannot be read as bytes, so the picker is a button that hands over one archive.
vi.mock('@/components/ui/file-picker', () => ({
  FilePickerButton: ({ label, onPickMany }: { label: string; onPickMany: (files: unknown[]) => void }) => (
    <button type="button" onClick={() => onPickMany([PICKED])}>
      {label}
    </button>
  ),
}));

const PICKED_BYTES = new TextEncoder().encode('PK\u0003\u0004');
const PICKED = {
  name: 'backup.zip',
  path: 'backup.zip',
  type: 'application/zip',
  size: PICKED_BYTES.byteLength,
  text: '',
  // What `read="none"` hands over: the file itself, unread, for fetch to stream.
  blob: new Blob([PICKED_BYTES], { type: 'application/zip' }),
};

/** What a restore answers with, a little of everything. */
const REPORT: BackupReport = {
  manifest: {
    format: 'mcp-skills-backup',
    version: 1,
    scope: 'all',
    exportedAt: '2026-12-10T09:00:00.000Z',
    serverVersion: '5.3.4',
  },
  skills: [
    { name: 'deploy-it', result: 'added' },
    { name: 'old-skill', result: 'differs', detail: 'it differs' },
  ],
  workspaces: [{ slug: 'team', result: 'created' }],
  settings: { result: 'applied' },
};

/** Renders the dialog as the skills page does. */
function renderDialog() {
  render(<BackupDialog open onOpenChange={vi.fn()} />);
}

/** Moves to the restore tab. */
async function toRestoreTab() {
  await userEvent.click(screen.getByRole('tab', { name: 'Restore' }));
}

describe('BackupDialog', () => {
  beforeEach(() => {
    exportBackup.mockReset().mockResolvedValue(new Blob(['zip']));
    mutate.mockReset();
    toasts.apiError.mockReset();
    // jsdom has neither; they stay defined, as the URL is revoked a task after the click.
    URL.createObjectURL = () => 'blob:backup';
    URL.revokeObjectURL = () => {};
  });

  it('downloads the archive at the scope chosen', async () => {
    const downloads: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    renderDialog();

    await userEvent.click(screen.getByRole('radio', { name: /Skills only/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Download backup' }));

    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toMatch(/^mcp-skills-backup-skills-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(exportBackup).toHaveBeenCalledWith('skills');
    click.mockRestore();
  });

  it('keeps the restore disabled until an archive is picked', async () => {
    renderDialog();

    await toRestoreTab();

    expect(screen.getByRole('button', { name: 'Restore backup' })).toBeDisabled();
  });

  it('restores the picked archive and shows what it did', async () => {
    mutate.mockImplementation((_vars, options) => options.onSuccess(REPORT));
    renderDialog();

    await toRestoreTab();
    await userEvent.click(screen.getByRole('button', { name: 'Choose a backup .zip' }));
    expect(screen.getByText(/backup\.zip/)).toBeVisible();
    await userEvent.click(screen.getByRole('switch', { name: 'Replace skills that differ' }));
    await userEvent.click(screen.getByRole('button', { name: 'Restore backup' }));

    await waitFor(() => expect(mutate).toHaveBeenCalled());
    const vars = mutate.mock.calls[0]?.[0] as { zip: Blob; replace: boolean };
    expect(vars.replace).toBe(true);
    // The picked file goes over as it is: the same Blob, so fetch streams it from disk.
    expect(vars.zip).toBe(PICKED.blob);
    expect(await screen.findByText('deploy-it')).toBeVisible();
    expect(screen.getByText('workspace team')).toBeVisible();
    expect(screen.getByText('1 added, 0 replaced, 0 unchanged, 0 synced, 1 not imported')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
  });
});
