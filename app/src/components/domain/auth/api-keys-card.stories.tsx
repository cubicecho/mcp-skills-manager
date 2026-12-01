import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { API_KEY } from '@/storybook/fixtures';
import { apiError, apiRequest, pending } from '@/storybook/mock-api';
import { ApiKeysCard } from './api-keys-card';

const meta = {
  component: ApiKeysCard,
  parameters: { api: { ApiKeys: { apiKeys: [API_KEY] }, RevokeApiKey: { revokeApiKey: API_KEY.id } } },
} satisfies Meta<typeof ApiKeysCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ListsTheKeys: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Claude Code')).toBeVisible();
    await expect(canvas.getByText(/mcps_a….*last used/)).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'New API key' }));
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('dialog', { name: 'New API key' })).toBeVisible();
  },
};

export const RevokesOnceConfirmed: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Revoke Claude Code' }));
    await userEvent.click(await body.findByRole('button', { name: 'Revoke key' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('RevokeApiKey', { id: API_KEY.id }));
    await expect(await body.findByText('Revoked Claude Code')).toBeVisible();
  },
};

export const ANeverUsedKeyThatExpires: Story = {
  parameters: {
    api: { ApiKeys: { apiKeys: [{ ...API_KEY, lastUsedAt: null, expiresAt: '2030-06-15T12:00:00.000Z' }] } },
  },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/expires .*2030.*never used/)).toBeVisible();
  },
};

export const None: Story = {
  parameters: { api: { ApiKeys: { apiKeys: [] } } },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/No API keys yet/)).toBeVisible();
  },
};

export const CannotBeRead: Story = {
  parameters: { api: { ApiKeys: apiError(HttpStatus.InternalServerError, 'Unexpected error.') } },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText('Unexpected error.')).toBeVisible();
  },
};

export const Loading: Story = {
  parameters: { api: { ApiKeys: pending() } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: 'New API key' })).toBeVisible();
    await expect(canvas.queryByText(/No API keys yet/)).toBeNull();
  },
};
