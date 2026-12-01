import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { appRoutes, SETTINGS, STATUS } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';

const meta = {
  title: 'routes/settings',
  parameters: {
    route: '/settings',
    api: appRoutes({
      UpdateSettings: { updateSettings: { ...SETTINGS, authoringEnabled: false } },
      Reload: { reload: { ...STATUS, skillCount: 7 } },
    }),
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ShowsTheStatus: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('4.5.1')).toBeVisible();
    await expect(await canvas.findByText('Claude Code')).toBeVisible();
    await expect(await canvas.findByText('Signed in as Ada, the admin.')).toBeVisible();
    await expect(await canvas.findByRole('switch', { name: 'Allow agents to author skills' })).toBeChecked();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const TurnsAuthoringOff: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('switch', { name: 'Allow agents to author skills' }));
    await expect(await body.findByText('Agent authoring disabled — endpoints read-only')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('UpdateSettings', { input: { authoringEnabled: false } });
  },
};

export const SaysWhyAChangeFailed: Story = {
  parameters: { api: appRoutes({ UpdateSettings: apiError(HttpStatus.BadRequest, 'Not now') }) },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('switch', { name: 'Advertise on the local network' }));
    await expect(await body.findByText('Not now')).toBeVisible();
    await expect(body.getByRole('switch', { name: 'Advertise on the local network' })).not.toBeChecked();
  },
};

export const Reloads: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Reload' }));
    await expect(await body.findByText('Reloaded: 7 skills, 1 workspaces')).toBeVisible();
  },
};
