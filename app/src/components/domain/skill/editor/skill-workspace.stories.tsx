import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { appRoutes } from '@/storybook/fixtures';
import { aSkill } from '@/test/fixtures';
import { SkillWorkspace } from './skill-workspace';

const meta = {
  component: SkillWorkspace,
  args: {
    skill: aSkill({
      body: '# Commit messages',
      version: 3,
      files: [
        { path: 'docs', type: 'dir', size: 0 },
        { path: 'docs/notes.md', type: 'file', size: 25 },
      ],
    }),
    selected: undefined,
    startEditing: false,
    onSelect: fn(),
    onEditStarted: fn(),
  },
  parameters: { api: appRoutes() },
} satisfies Meta<typeof SkillWorkspace>;
export default meta;
type Story = StoryObj<typeof meta>;

export const PreviewsTheSkill: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Commit messages' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /^notes\.md/ }));
    await expect(args.onSelect).toHaveBeenCalledWith('docs/notes.md', undefined);
  },
};

export const StartsInTheEditor: Story = {
  args: { selected: 'docs/notes.md', startEditing: true },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('textbox', { name: 'docs/notes.md' })).toBeVisible();
    await expect(args.onEditStarted).toHaveBeenCalled();
  },
};

export const AsksBeforeUnsavedEditsAreLeft: Story = {
  args: { startEditing: true },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: 'Skill body' }), ' more');
    await userEvent.click(body.getByRole('button', { name: 'Close' }));
    await expect(await body.findByText('Discard unsaved changes?')).toBeVisible();
  },
};
