import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { fileContent } from '@/storybook/fixtures';
import { A_SOURCE, aSkill } from '@/test/fixtures';
import { FilePreview } from './file-preview';
import { SKILL_MD_KEY } from './skill-file-key';

const SKILL = aSkill({
  body: '# Commit messages\n\nSay what changed.',
  files: [
    { path: 'docs/notes.md', type: 'file', size: 25 },
    { path: 'run.sh', type: 'file', size: 4 },
  ],
});

const meta = {
  component: FilePreview,
  args: { skill: SKILL, path: SKILL_MD_KEY, onEdit: fn() },
  parameters: { api: { SkillFileContent: fileContent() } },
} satisfies Meta<typeof FilePreview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TheSkillsOwnMarkdown: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Commit messages' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Edit' }));
    await expect(args.onEdit).toHaveBeenCalledOnce();
  },
};

export const AMarkdownFile: Story = {
  args: { path: 'docs/notes.md' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Notes' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Edit' })).toBeEnabled();
  },
};

export const AnotherFileIsReadOnly: Story = {
  args: { path: 'run.sh' },
  parameters: { api: { SkillFileContent: fileContent({ path: 'run.sh', content: 'echo', size: 4 }) } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('echo')).toBeVisible();
    await expect(canvas.getByText('Read-only')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Edit' })).toBeNull();
  },
};

export const ALinkedSkill: Story = {
  args: { skill: { ...SKILL, source: A_SOURCE } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Git source')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Edit' })).toBeNull();
  },
};
