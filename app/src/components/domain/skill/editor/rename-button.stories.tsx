import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { skillRow } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID, aSkill } from '@/test/fixtures';
import { RenameButton } from './rename-button';

const meta = {
  component: RenameButton,
  args: { skill: aSkill({ name: 'old-name', version: 3 }) },
  parameters: { api: { UpdateSkill: { updateSkill: skillRow({ name: 'new-name' }) } } },
} satisfies Meta<typeof RenameButton>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Asks for a new name. */
async function rename(canvasElement: HTMLElement, name: string) {
  const body = within(canvasElement.ownerDocument.body);
  await userEvent.click(await body.findByRole('button', { name: 'Rename skill' }));
  const box = await body.findByRole('textbox', { name: 'Skill id' });
  await expect(box).toHaveValue('old-name');
  await userEvent.clear(box);
  await userEvent.type(box, name);
  await userEvent.click(body.getByRole('button', { name: 'Rename' }));
  return body;
}

export const Renames: Story = {
  play: async ({ canvasElement }) => {
    const body = await rename(canvasElement, 'new-name');
    await expect(await body.findByText('Renamed to new-name')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('UpdateSkill', {
      id: A_SKILL_ID,
      input: { name: 'new-name', baseVersion: 3 },
    });
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
  },
};

export const RefusesWhatIsNoSlug: Story = {
  play: async ({ canvasElement }) => {
    const body = await rename(canvasElement, 'commit.messages');
    await expect(
      await body.findByText('Must be a lowercase slug (letters, digits, dashes, underscores).'),
    ).toBeVisible();
    await expect(apiRequest).not.toHaveBeenCalled();
  },
};

export const StaysOpenWhenTheNameIsTaken: Story = {
  parameters: { api: { UpdateSkill: apiError(HttpStatus.Conflict, 'Skill "new-name" already exists') } },
  play: async ({ canvasElement }) => {
    const body = await rename(canvasElement, 'new-name');
    await expect(await body.findByText('Skill "new-name" already exists')).toBeVisible();
    await expect(body.getByRole('textbox', { name: 'Skill id' })).toHaveValue('new-name');
  },
};
