import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { skillRow } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID, A_SOURCE, aSkill } from '@/test/fixtures';
import { SourcePanel } from './source-panel';

const meta = {
  component: SourcePanel,
  args: { skill: aSkill({ source: A_SOURCE }), source: A_SOURCE },
  parameters: { api: { UnlinkSkillSource: { unlinkSkillSource: skillRow() } } },
} satisfies Meta<typeof SourcePanel>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SaysWhereItComesFrom: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(A_SOURCE.repo)).toBeVisible();
    await expect(canvas.getByText('Default branch')).toBeVisible();
    await expect(canvas.getByText('Repo root')).toBeVisible();
    await expect(canvas.getByText('abc1234')).toBeVisible();
  },
};

export const UnlinksOnceConfirmed: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Unlink from Git' }));
    await userEvent.click(await body.findByRole('button', { name: 'Unlink' }));
    await expect(await body.findByText(/can be edited here again/)).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('UnlinkSkillSource', { id: A_SKILL_ID });
  },
};
