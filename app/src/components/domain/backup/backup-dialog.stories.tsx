import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { BackupDialog } from './backup-dialog';

/** What the server answers a restore with, a little of everything. */
const REPORT = {
  manifest: {
    format: 'mcp-skills-backup',
    version: 1,
    scope: 'all',
    exportedAt: '2026-12-10T09:00:00.000Z',
    serverVersion: '5.3.4',
  },
  skills: [
    { name: 'deploy-it', result: 'added' },
    { name: 'old-skill', result: 'differs', detail: 'it differs (--replace replaces it, keeping its history)' },
  ],
  workspaces: [{ slug: 'team', result: 'created' }],
  settings: { result: 'applied' },
};

const meta = {
  component: BackupDialog,
  args: { open: true, onOpenChange: fn() },
  parameters: { api: { 'POST /api/backup': REPORT } },
} satisfies Meta<typeof BackupDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ExportsAtAChoiceOfScope: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('dialog', { name: 'Server backup' })).toBeVisible();
    // A whole backup is what "backup" means, so it is what is chosen to start with.
    await expect(body.getByRole('radio', { name: /Everything/ })).toBeChecked();
    await expect(body.getByText(/may be sensitive/)).toBeVisible();
    await userEvent.click(body.getByRole('radio', { name: /Skills only/ }));
    await expect(body.getByRole('radio', { name: /Skills only/ })).toBeChecked();
    await expect(body.getByRole('radio', { name: /Everything/ })).not.toBeChecked();
  },
};

export const RestoresAFileAndShowsTheReport: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('tab', { name: 'Restore' }));
    await expect(await body.findByRole('button', { name: 'Choose a backup .zip' })).toBeVisible();
    await expect(body.getByRole('button', { name: 'Restore backup' })).toBeDisabled();
    // The dialog lives in a portal on the body, so the picker's input is not inside the canvas.
    const input = canvasElement.ownerDocument.querySelector<HTMLInputElement>('input[accept]');
    if (input === null) {
      throw new Error('The picker has no file input');
    }
    await userEvent.upload(input, new File(['PK\u0003\u0004backup'], 'backup.zip', { type: 'application/zip' }));
    await expect(await body.findByText(/backup\.zip/)).toBeVisible();
    await expect(body.getByRole('button', { name: 'Restore backup' })).toBeEnabled();
    await userEvent.click(body.getByRole('button', { name: 'Restore backup' }));
    await expect(await body.findByText('deploy-it')).toBeVisible();
    await expect(body.getByText('workspace team')).toBeVisible();
    await expect(body.getByRole('button', { name: 'Done' })).toBeVisible();
  },
};
