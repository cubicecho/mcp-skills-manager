import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { SECOND_SKILL, skillRow, WORKSPACE_ID } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';
import { WorkspaceDialog } from './workspace-dialog';

const meta = {
  component: WorkspaceDialog,
  args: { open: true, onOpenChange: fn() },
  parameters: {
    api: {
      Skills: { skills: [skillRow(), SECOND_SKILL] },
      CreateWorkspace: { createWorkspace: { id: WORKSPACE_ID } },
      UpdateWorkspace: { updateWorkspace: { id: WORKSPACE_ID } },
    },
  },
} satisfies Meta<typeof WorkspaceDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CreatesWithTheChosenSkills: Story = {
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: /^Name/ }), 'Backend');
    await userEvent.click(body.getByRole('combobox', { name: 'Skills' }));
    await userEvent.click(await body.findByRole('option', { name: /deploy/ }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(await body.findByRole('button', { name: 'Create' }));
    await waitFor(() => expect(args.onOpenChange).toHaveBeenCalledWith(false));
    await expect(apiRequest).toHaveBeenCalledWith('CreateWorkspace', {
      input: { name: 'Backend', description: '', enabled: true, skills: ['deploy'] },
    });
  },
};

export const RequiresAName: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Create' }));
    await expect(await body.findByText('Give the workspace a name.')).toBeVisible();
    await expect(apiRequest).not.toHaveBeenCalledWith('CreateWorkspace', expect.anything());
  },
};

export const EditsAWorkspace: Story = {
  args: {
    workspace: {
      id: WORKSPACE_ID,
      name: 'Backend',
      slug: 'backend',
      path: '/mcp/w/backend',
      enabled: true,
      description: undefined,
      skillToolMode: undefined,
      skills: ['deploy'],
    },
  },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('dialog', { name: 'Edit workspace "Backend"' })).toBeVisible();
    await expect(body.getByText('/mcp/w/backend')).toBeVisible();
    await userEvent.type(body.getByRole('textbox', { name: 'Description' }), 'Ours');
    await userEvent.click(body.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(args.onOpenChange).toHaveBeenCalledWith(false));
    await expect(apiRequest).toHaveBeenCalledWith('UpdateWorkspace', {
      id: WORKSPACE_ID,
      // A null mode clears the override.
      input: { name: 'Backend', description: 'Ours', enabled: true, skills: ['deploy'], skillToolMode: null },
    });
  },
};
