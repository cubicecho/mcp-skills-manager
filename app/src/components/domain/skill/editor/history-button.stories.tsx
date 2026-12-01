import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { FIRST_VERSION, skillRow, VERSION_ROWS } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID, A_SOURCE, aSkill } from '@/test/fixtures';
import { HistoryButton } from './history-button';

const SKILL = aSkill({
  description: 'New',
  body: '# New',
  version: 3,
  files: [{ path: 'added.md', type: 'file', size: 3 }],
});

const meta = {
  component: HistoryButton,
  args: { skill: SKILL },
  parameters: {
    api: {
      SkillVersions: { skillVersions: VERSION_ROWS },
      SkillVersion: FIRST_VERSION,
      RestoreSkillVersion: { restoreSkillVersion: skillRow({ version: 4 }) },
    },
  },
} satisfies Meta<typeof HistoryButton>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens the history. */
async function openHistory(canvasElement: HTMLElement) {
  const body = within(canvasElement.ownerDocument.body);
  await userEvent.click(await body.findByRole('button', { name: 'Version history' }));
  await expect(await body.findByRole('dialog')).toBeVisible();
  return body;
}

export const ShowsWhatRestoringChangesThenRestores: Story = {
  play: async ({ canvasElement }) => {
    const body = await openHistory(canvasElement);
    await expect(body.getByRole('button', { name: 'Restore' })).toBeDisabled();
    await userEvent.click(await body.findByRole('button', { name: /Version 1/ }));
    const diff = await body.findByRole('region', { name: 'Version 1 against the current one' });
    await expect(diff).toHaveTextContent('Removed: # New');
    await expect(diff).toHaveTextContent('Added: # First draft');
    await expect(body.getByRole('region', { name: /^Files of version 1/ })).toHaveTextContent('Removed: added.md');

    await userEvent.click(body.getByRole('button', { name: 'Restore' }));
    await expect(await body.findByText('Restored version 1')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('RestoreSkillVersion', {
      id: A_SKILL_ID,
      version: 1,
      baseVersion: 3,
    });
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
  },
};

export const NothingToGoBackTo: Story = {
  parameters: { api: { SkillVersions: { skillVersions: [] } } },
  play: async ({ canvasElement }) => {
    const body = await openHistory(canvasElement);
    await expect(await body.findByText('No earlier versions')).toBeVisible();
  },
};

export const Failed: Story = {
  parameters: { api: { SkillVersions: apiError(HttpStatus.BadRequest, 'No such skill') } },
  play: async ({ canvasElement }) => {
    const body = await openHistory(canvasElement);
    await expect(await body.findByText('Couldn’t load the history')).toBeVisible();
    await expect(body.getByText('No such skill')).toBeVisible();
  },
};

/** A linked skill's content is the repo's. */
export const ALinkedSkillIsNotRestored: Story = {
  args: { skill: { ...SKILL, source: A_SOURCE } },
  play: async ({ canvasElement }) => {
    const body = await openHistory(canvasElement);
    await userEvent.click(await body.findByRole('button', { name: /Version 1/ }));
    await body.findByRole('region', { name: 'Version 1 against the current one' });
    await expect(body.getByRole('button', { name: 'Restore' })).toBeDisabled();
    await expect(body.getByText('Unlink it from Git to restore.')).toBeVisible();
  },
};
