import { ApiErrorCode, HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { skillRow } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID, A_SOURCE, aSkill } from '@/test/fixtures';
import { FilesPanel } from './files-panel';
import { SKILL_MD_KEY } from './skill-file-key';

const SKILL = aSkill({
  version: 3,
  files: [
    { path: 'docs', type: 'dir', size: 0 },
    { path: 'docs/notes.md', type: 'file', size: 1536 },
    { path: 'logo.png', type: 'file', size: 12 },
  ],
});

const meta = {
  component: FilesPanel,
  args: { skill: SKILL, selected: SKILL_MD_KEY, onSelect: fn(), onMove: fn() },
} satisfies Meta<typeof FilesPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ListsTheFiles: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const tree = await canvas.findByLabelText('Skill files');
    await expect(within(tree).getByText('SKILL.md')).toBeVisible();
    await expect(within(tree).getByText('1.5 KB')).toBeVisible();
    await userEvent.click(within(tree).getByText('logo.png'));
    await expect(args.onSelect).toHaveBeenCalledWith('logo.png');
  },
};

/** A new file says it must be new, so one already there is not emptied. */
export const RefusesANewFileOverAnOldOne: Story = {
  parameters: {
    api: { WriteSkillFile: apiError(HttpStatus.Conflict, '"logo.png" already exists', ApiErrorCode.PathExists) },
  },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'New file' }));
    await userEvent.type(await body.findByRole('textbox', { name: 'Path' }), 'logo.png');
    await userEvent.click(body.getByRole('button', { name: 'Create file' }));
    await expect(await body.findByText('"logo.png" already exists')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('WriteSkillFile', {
      id: A_SKILL_ID,
      input: { path: 'logo.png', content: '', baseVersion: 3, mustBeNew: true },
    });
    // The question stays, with what was typed.
    await expect(body.getByRole('textbox', { name: 'Path' })).toHaveValue('logo.png');
    await expect(args.onSelect).not.toHaveBeenCalled();
  },
};

/** Deleting what someone else has changed since is refused, and the list is read again. */
export const RefusesAStaleDelete: Story = {
  parameters: {
    api: {
      DeleteSkillPath: apiError(HttpStatus.Conflict, 'changed', ApiErrorCode.StaleEdit),
      SkillById: { skill: skillRow() },
    },
  },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Actions for logo.png' }));
    await userEvent.click(await body.findByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(await body.findByRole('button', { name: 'Delete' }));
    await expect(await body.findByText(/Nothing was changed: someone else has changed this/)).toBeVisible();
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('SkillById', { id: A_SKILL_ID }));
  },
};

export const ALinkedSkillIsOnlyRead: Story = {
  args: { skill: { ...SKILL, source: A_SOURCE } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: 'Sync from Git' })).toBeEnabled();
    await expect(canvas.queryByRole('button', { name: 'New file' })).toBeNull();
    await expect(canvas.queryByRole('button', { name: 'Actions for logo.png' })).toBeNull();
  },
};

export const ASingleFile: Story = {
  args: { skill: aSkill({ format: 'file', path: 'commit-messages.md' }) },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('button', { name: /^commit-messages\.md/ })).toBeVisible();
  },
};
