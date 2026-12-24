import { SKILL_NAME_RULE } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { SOURCE_ROW, skillRow } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';
import { GIT_SKILL_FORM_ID, GitSkillForm } from './git-skill-form';

const meta = {
  component: GitSkillForm,
  args: { onStatusChange: fn(), onImported: fn() },
  render: (args) => (
    <>
      <GitSkillForm {...args} />
      <button type="submit" form={GIT_SKILL_FORM_ID}>
        Link skill
      </button>
    </>
  ),
  parameters: { api: { ImportGitSkill: { importGitSkill: skillRow({ name: 'commits', source: SOURCE_ROW }) } } },
} satisfies Meta<typeof GitSkillForm>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LinksAndGoesToTheSkill: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole('textbox', { name: /^Repository URL/ }), 'https://github.com/o/r');
    await userEvent.type(canvas.getByRole('textbox', { name: /^Skill id/ }), 'commits');
    await waitFor(() =>
      expect(args.onStatusChange).toHaveBeenLastCalledWith({ ready: true, pending: false, dirty: true }),
    );
    await userEvent.click(canvas.getByRole('button', { name: 'Link skill' }));
    await expect(await canvas.findByText('Navigated to /skills/commits')).toBeVisible();
    await expect(args.onImported).toHaveBeenCalled();
    await expect(apiRequest).toHaveBeenCalledWith('ImportGitSkill', {
      name: 'commits',
      source: { repo: 'https://github.com/o/r' },
    });
  },
};

export const RefusesAnIdThatIsNoSlug: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole('textbox', { name: /^Skill id/ }), 'No Slug');
    await expect(await canvas.findByText(`Must be ${SKILL_NAME_RULE}.`)).toBeVisible();
  },
};
