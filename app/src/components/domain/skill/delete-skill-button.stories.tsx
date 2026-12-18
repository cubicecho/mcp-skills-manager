import { ApiErrorCode, HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID, aSkill } from '@/test/fixtures';
import { DeleteSkillButton } from './delete-skill-button';

const meta = {
  component: DeleteSkillButton,
  args: { skill: aSkill({ name: 'commits', version: 3 }), onDeleted: fn() },
  parameters: { api: { DeleteSkill: { deleteSkill: A_SKILL_ID } } },
} satisfies Meta<typeof DeleteSkillButton>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens the confirm dialog. */
async function askToDelete(canvasElement: HTMLElement) {
  const body = within(canvasElement.ownerDocument.body);
  await userEvent.click(await body.findByRole('button', { name: 'Delete commits' }));
  return body;
}

/** The dialog says what goes with the skill, and Cancel deletes nothing. */
export const AsksBeforeDeleting: Story = {
  play: async ({ args, canvasElement }) => {
    const body = await askToDelete(canvasElement);
    await expect(await body.findByText('Delete skill "commits"?')).toBeVisible();
    await expect(
      body.getByText(/its supporting files and its history\. Workspaces that list it drop it\./),
    ).toBeVisible();
    await userEvent.click(body.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(body.queryByText('Delete skill "commits"?')).toBeNull());
    await expect(apiRequest).not.toHaveBeenCalledWith('DeleteSkill', expect.anything());
    await expect(args.onDeleted).not.toHaveBeenCalled();
  },
};

/** The delete names the version shown, so a skill changed since is not deleted unseen. */
export const DeletesTheVersionShown: Story = {
  play: async ({ args, canvasElement }) => {
    const body = await askToDelete(canvasElement);
    await userEvent.click(await body.findByRole('button', { name: 'Delete' }));
    await expect(apiRequest).toHaveBeenCalledWith('DeleteSkill', { id: A_SKILL_ID, baseVersion: 3 });
    await waitFor(() => expect(args.onDeleted).toHaveBeenCalledOnce());
  },
};

/** A refused delete says why, and the skill stays. */
export const SaysWhyADeleteWasRefused: Story = {
  parameters: {
    api: { DeleteSkill: apiError(HttpStatus.Conflict, 'Skill "commits" has changed', ApiErrorCode.StaleEdit) },
  },
  play: async ({ args, canvasElement }) => {
    const body = await askToDelete(canvasElement);
    await userEvent.click(await body.findByRole('button', { name: 'Delete' }));
    await expect(await body.findByText('Skill "commits" has changed')).toBeVisible();
    await expect(args.onDeleted).not.toHaveBeenCalled();
  },
};
