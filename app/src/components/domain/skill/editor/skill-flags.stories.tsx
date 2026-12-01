import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { skillRow } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID, A_SOURCE, aSkill } from '@/test/fixtures';
import { SkillFlags } from './skill-flags';

const meta = {
  component: SkillFlags,
  args: { skill: aSkill({ global: true, readOnly: false, version: 3 }) },
  parameters: { api: { UpdateSkill: { updateSkill: skillRow() } } },
} satisfies Meta<typeof SkillFlags>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NamedByTheirRows: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('switch', { name: 'Serve on root /mcp' })).toBeChecked();
    await expect(canvas.getByRole('switch', { name: 'Read-only for agents' })).not.toBeChecked();
  },
};

export const TakesASkillOffTheRoot: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('switch', { name: 'Serve on root /mcp' }));
    await expect(await body.findByText('Now workspace-scoped — hidden from root /mcp')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('UpdateSkill', {
      id: A_SKILL_ID,
      input: { global: false, baseVersion: 3 },
    });
  },
};

export const MakesASkillReadOnly: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('switch', { name: 'Read-only for agents' }));
    await expect(await body.findByText('Now read-only — agents can no longer modify it')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('UpdateSkill', {
      id: A_SKILL_ID,
      input: { readOnly: true, baseVersion: 3 },
    });
  },
};

export const OfALinkedSkill: Story = {
  args: { skill: aSkill({ source: A_SOURCE }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/Agents can never modify a skill linked to a git source/)).toBeVisible();
    await expect(canvas.getByRole('switch', { name: 'Read-only for agents' })).toBeEnabled();
  },
};
