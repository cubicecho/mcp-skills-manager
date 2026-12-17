import { ApiErrorCode, HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { SOURCE_ROW, skillRow } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID, A_SOURCE, aSkill } from '@/test/fixtures';
import { SkillToolbar } from './skill-toolbar';

const ROUTE = `PUT /api/skills/${A_SKILL_ID}/files`;
let version = 3;

const meta = {
  component: SkillToolbar,
  args: { skill: aSkill({ version: 3 }), onNewFile: fn(), onNewFolder: fn() },
  beforeEach: () => {
    version = 3;
  },
  parameters: {
    api: {
      [ROUTE]: () => {
        version += 1;
        return { id: A_SKILL_ID, name: 'commit-messages', version };
      },
      SyncSkill: { syncSkill: { changed: false, skill: skillRow({ source: SOURCE_ROW }) } },
      [`GET /api/skills/${A_SKILL_ID}/export`]: new Blob(['zip']),
      DeleteSkill: { deleteSkill: A_SKILL_ID },
    },
  },
} satisfies Meta<typeof SkillToolbar>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Picks two files through the Add files button. */
async function addFiles(canvasElement: HTMLElement) {
  const body = within(canvasElement.ownerDocument.body);
  await body.findByRole('button', { name: 'Add files' });
  const input = canvasElement.querySelector<HTMLInputElement>('input[type=file]:not([webkitdirectory])');
  if (input === null) {
    throw new Error('Add files has no file input');
  }
  await userEvent.upload(input, [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')]);
  return body;
}

/** Each file is based on the save before it. */
export const AddsFiles: Story = {
  play: async ({ canvasElement }) => {
    const body = await addFiles(canvasElement);
    await expect(await body.findByText('Added 2 files')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith(ROUTE, expect.objectContaining({ path: 'a.txt', baseVersion: 3 }));
    await expect(apiRequest).toHaveBeenCalledWith(ROUTE, expect.objectContaining({ path: 'b.txt', baseVersion: 4 }));
  },
};

export const StopsAtAFileSomeoneElseChanged: Story = {
  parameters: {
    api: {
      [ROUTE]: apiError(HttpStatus.Conflict, 'changed', ApiErrorCode.StaleEdit),
      SkillById: { skill: skillRow() },
    },
  },
  play: async ({ canvasElement }) => {
    const body = await addFiles(canvasElement);
    await expect(await body.findByText(/Someone else has changed one of these files/)).toBeVisible();
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('SkillById', { id: A_SKILL_ID }));
    await expect(apiRequest).not.toHaveBeenCalledWith(ROUTE, expect.objectContaining({ path: 'b.txt' }));
  },
};

export const AsksForNewFilesAndFolders: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'New file' }));
    await expect(args.onNewFile).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: 'New folder' }));
    await expect(args.onNewFolder).toHaveBeenCalledOnce();
  },
};

export const SyncsALinkedSkill: Story = {
  args: { skill: aSkill({ source: A_SOURCE }) },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Sync from Git' }));
    await expect(await body.findByText('Already up to date')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('SyncSkill', { id: A_SKILL_ID });
    await expect(body.queryByRole('button', { name: 'New file' })).toBeNull();
    await expect(body.queryByRole('button', { name: 'Link to Git source' })).toBeNull();
  },
};

/** Deleting from the skill's own page asks first, then says it is done. */
export const DeletesTheSkill: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Delete commit-messages' }));
    await userEvent.click(await body.findByRole('button', { name: 'Delete' }));
    await expect(apiRequest).toHaveBeenCalledWith('DeleteSkill', { id: A_SKILL_ID, baseVersion: 3 });
    await expect(await body.findByText('Deleted commit-messages')).toBeVisible();
  },
};

/** The git lock is on content: a linked skill can still be deleted. */
export const DeletesALinkedSkill: Story = {
  args: { skill: aSkill({ source: A_SOURCE }) },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('button', { name: 'Delete commit-messages' })).toBeEnabled();
  },
};
