import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { API_KEY } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { storyClient } from '@/storybook/providers';
import { CreateApiKeyDialog } from './create-api-key-dialog';

const KEY = 'mcps_made-up-for-the-story';

const meta = {
  component: CreateApiKeyDialog,
  args: { open: true, onOpenChange: fn() },
  parameters: { api: { CreateApiKey: { createApiKey: { key: KEY, apiKey: API_KEY } } } },
} satisfies Meta<typeof CreateApiKeyDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ShowsTheKeyOnce: Story = {
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: /^Name/ }), ' Claude Code ');
    await userEvent.click(body.getByRole('button', { name: 'Make key' }));
    await expect(await body.findByText(KEY)).toBeVisible();
    await expect(body.getByRole('button', { name: 'Copy API key' })).toBeEnabled();
    await expect(apiRequest).toHaveBeenCalledWith('CreateApiKey', { name: 'Claude Code' });
    const cached = JSON.stringify([
      storyClient.current
        ?.getQueryCache()
        .getAll()
        .map(({ queryKey, state }) => [queryKey, state.data]),
      storyClient.current
        ?.getMutationCache()
        .getAll()
        .map(({ state }) => state),
    ]);
    await waitFor(() => expect(cached).not.toContain(KEY));
    await userEvent.click(body.getByRole('button', { name: 'Done' }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};

export const NeedsAName: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Make key' }));
    await expect(await body.findByText('Give the key a name.')).toBeVisible();
    await expect(apiRequest).not.toHaveBeenCalled();
  },
};

export const Expires: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: /^Name/ }), 'CI');
    await userEvent.click(body.getByRole('combobox', { name: 'Expires' }));
    await userEvent.click(await body.findByRole('option', { name: 'In 30 days' }));
    await userEvent.click(await body.findByRole('button', { name: 'Make key' }));
    await body.findByText(KEY);
    await expect(apiRequest).toHaveBeenCalledWith('CreateApiKey', { name: 'CI', expiresInDays: 30 });
  },
};

export const SaysWhyItFailed: Story = {
  parameters: { api: { CreateApiKey: apiError(HttpStatus.Forbidden, 'An API key cannot.') } },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: /^Name/ }), 'CI');
    await userEvent.click(body.getByRole('button', { name: 'Make key' }));
    await expect(await body.findByText('An API key cannot.')).toBeVisible();
    await expect(body.getByRole('textbox', { name: /^Name/ })).toHaveValue('CI');
  },
};
