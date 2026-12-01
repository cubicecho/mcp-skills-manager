import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { appRoutes, WORKSPACE_ID } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';

const meta = {
  title: 'routes/workspaces',
  parameters: { route: '/workspaces', api: appRoutes({ DeleteWorkspace: { deleteWorkspace: WORKSPACE_ID } }) },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ListsTheWorkspaces: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const row = within(await canvas.findByRole('row', { name: /Backend/ }));
    await expect(row.getByText('/mcp/w/backend')).toBeVisible();
    await expect(row.getByText(/1\s+skill/)).toBeVisible();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const DeletesOnceConfirmed: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Delete Backend' }));
    await userEvent.click(await body.findByRole('button', { name: 'Delete' }));
    await expect(apiRequest).toHaveBeenCalledWith('DeleteWorkspace', { id: WORKSPACE_ID, baseVersion: 3 });
  },
};

export const OpensOneToEdit: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Edit Backend' }));
    await expect(await body.findByRole('dialog', { name: 'Edit workspace "Backend"' })).toBeVisible();
  },
};

export const NoneYet: Story = {
  parameters: { api: appRoutes({ Workspaces: { workspaces: [] }, WorkspaceSkills: { workspaceSkills: [] } }) },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText('No workspaces yet')).toBeVisible();
  },
};
