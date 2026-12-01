import { ApiErrorCode, HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Workspace } from '@/lib/api';
import { OTHER_SKILL_ID, SECOND_SKILL, skillRow, WORKSPACE_ID, WORKSPACE_ROW } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID } from '@/test/fixtures';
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

/** The workspace the dialog edits. */
const WORKSPACE: Workspace = {
  id: WORKSPACE_ID,
  name: 'Backend',
  slug: 'backend',
  path: '/mcp/w/backend',
  version: 3,
  enabled: true,
  description: undefined,
  skillToolMode: undefined,
  skills: [{ id: OTHER_SKILL_ID, name: 'deploy' }],
};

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
      input: { name: 'Backend', description: '', enabled: true, skillIds: [OTHER_SKILL_ID] },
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

export const ClearsTheOverride: Story = {
  args: { workspace: { ...WORKSPACE, skillToolMode: 'loader' } },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('combobox', { name: 'MCP tool exposure' }));
    await userEvent.click(await body.findByRole('option', { name: 'Inherit global setting' }));
    // The closing list hides the rest from assistive technology for a moment.
    await userEvent.click(await body.findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(args.onOpenChange).toHaveBeenCalledWith(false));
    await expect(apiRequest).toHaveBeenCalledWith('UpdateWorkspace', {
      id: WORKSPACE_ID,
      input: { skillToolMode: null, baseVersion: 3 },
    });
  },
};

export const EditsAWorkspace: Story = {
  args: {
    workspace: WORKSPACE,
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
      // Only what was changed, so a workspace with a slug of its own keeps it.
      input: { description: 'Ours', baseVersion: 3 },
    });
  },
};

/** Both renamed it and only they changed its skills: the edits are kept, over what the workspace is now. */
export const KeepsTheEditsOverWhatSomeoneElseSaved: Story = {
  args: { workspace: WORKSPACE },
  parameters: {
    api: {
      UpdateWorkspace: ({ input }: { input: { baseVersion: number } }) =>
        input.baseVersion === WORKSPACE.version
          ? apiError(HttpStatus.Conflict, 'Workspace "Backend" has changed', ApiErrorCode.StaleEdit)
          : { updateWorkspace: { id: WORKSPACE_ID } },
      Workspaces: { workspaces: [{ ...WORKSPACE_ROW, name: 'Theirs', version: 4, description: null }] },
      WorkspaceSkills: {
        workspaceSkills: [
          { workspaceId: WORKSPACE_ID, position: 0, skill: { id: A_SKILL_ID, name: 'commit-messages' }, cursor: 'm' },
        ],
      },
    },
  },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const name = await body.findByRole('textbox', { name: /^Name/ });
    await userEvent.clear(name);
    await userEvent.type(name, 'Mine');
    await userEvent.click(body.getByRole('button', { name: 'Save' }));
    await userEvent.click(await body.findByRole('button', { name: 'Load the latest' }));
    await expect(await body.findByText('Saving replaces theirs with yours: Name.')).toBeVisible();
    await expect(name).toHaveValue('Mine');
    await expect(args.onOpenChange).not.toHaveBeenCalled();
    await userEvent.click(body.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(args.onOpenChange).toHaveBeenCalledWith(false));
    await expect(apiRequest).toHaveBeenLastCalledWith('UpdateWorkspace', {
      id: WORKSPACE_ID,
      input: { name: 'Mine', baseVersion: 4 },
    });
  },
};
