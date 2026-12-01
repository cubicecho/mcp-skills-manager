import { ApiErrorCode, HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { OTHER_SKILL_ID, skillRow } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID, A_SOURCE, aSkill } from '@/test/fixtures';
import { SkillsTable } from './skills-table';

const meta = {
  component: SkillsTable,
  args: {
    skills: [
      aSkill({ name: 'commits', description: 'Write commits', tags: ['git'], version: 3, source: A_SOURCE }),
      aSkill({ id: OTHER_SKILL_ID, name: 'deploy', format: 'file', global: false, readOnly: true }),
    ],
  },
  parameters: {
    api: { UpdateSkill: { updateSkill: skillRow() }, DeleteSkill: { deleteSkill: A_SKILL_ID } },
  },
} satisfies Meta<typeof SkillsTable>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OneRowPerSkill: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const commits = within(await canvas.findByRole('row', { name: /commits/ }));
    await expect(commits.getByText('Write commits')).toBeVisible();
    await expect(commits.getByText('git')).toBeVisible();
    await expect(commits.getByLabelText('Synced from a git repo')).toBeVisible();
    await expect(commits.getByRole('switch')).toBeChecked();
    const deploy = within(canvas.getByRole('row', { name: /deploy/ }));
    await expect(deploy.getByLabelText('Read-only for agents')).toBeVisible();
    await expect(deploy.getByRole('switch', { name: 'Serve "deploy" on the root /mcp endpoint' })).not.toBeChecked();
  },
};

export const DeletesTheVersionThatIsListed: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Delete commits' }));
    await userEvent.click(await body.findByRole('button', { name: 'Delete' }));
    await expect(apiRequest).toHaveBeenCalledWith('DeleteSkill', { id: A_SKILL_ID, baseVersion: 3 });
  },
};

export const SaysWhyADeleteWasRefused: Story = {
  parameters: {
    api: { DeleteSkill: apiError(HttpStatus.Conflict, 'Skill "commits" has changed', ApiErrorCode.StaleEdit) },
  },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Delete commits' }));
    await userEvent.click(await body.findByRole('button', { name: 'Delete' }));
    await expect(await body.findByText('Skill "commits" has changed')).toBeVisible();
  },
};

export const ServesASkillOnTheRoot: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('switch', { name: /Serve "deploy"/ }));
    await expect(await body.findByText('Now served on the root /mcp endpoint')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('UpdateSkill', {
      id: OTHER_SKILL_ID,
      input: { global: true, baseVersion: 1 },
    });
  },
};
