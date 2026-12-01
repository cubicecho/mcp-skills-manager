import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { getToken, requireAuth, setToken } from '@/lib/auth';
import { useServerStatus } from '@/lib/queries';
import { appRoutes } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { TokenGate } from './token-gate';

/** An app that asks the server something. */
function App() {
  const { data } = useServerStatus();
  const [openedAt] = useState(() => apiRequest.mock.calls.length);
  return <p>{data ? `the app, opened after ${openedAt} requests` : 'the app, waiting'}</p>;
}

const meta = {
  component: TokenGate,
  args: { contentSlot: <App /> },
  parameters: { api: appRoutes() },
} satisfies Meta<typeof TokenGate>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ShowsTheAppWhenNothingWasRefused: Story = {
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/^the app/)).toBeVisible();
  },
};

/** No token has been tried, so nothing is complained about. */
export const AsksForAToken: Story = {
  beforeEach: () => requireAuth(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const box = await canvas.findByLabelText('Token', { selector: 'input' });
    await expect(box).toHaveAttribute('type', 'password');
    await expect(canvas.queryByText('The server did not accept that token')).toBeNull();
    await expect(canvas.queryByText(/^the app/)).toBeNull();
    await expect(canvas.getByRole('button', { name: 'Unlock' })).toBeDisabled();
    await userEvent.type(box, '   ');
    await expect(canvas.getByRole('button', { name: 'Unlock' })).toBeDisabled();
  },
};

/** The token is stored without the space around it, and only sent in a header. */
export const UnlocksTheApp: Story = {
  beforeEach: () => requireAuth(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByLabelText('Token', { selector: 'input' }), '  made-up  ');
    await userEvent.click(canvas.getByRole('button', { name: 'Unlock' }));
    await expect(await canvas.findByText(/^the app/)).toBeVisible();
    await expect(getToken()).toBe('made-up');
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('ServerStatus', {}));
    // Nothing of it is left in the field for whoever is asked next.
    requireAuth();
    await expect(await canvas.findByLabelText('Token', { selector: 'input' })).toHaveValue('');
  },
};

/** A token the server refuses is said to be, and is not shown. */
export const SaysAStoredTokenWasRefused: Story = {
  beforeEach: () => setToken('made-up'),
  parameters: { api: { ServerStatus: apiError(HttpStatus.Unauthorized, 'Not authenticated') } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('The server did not accept that token')).toBeVisible();
    await expect(canvas.getByLabelText('Token', { selector: 'input' })).toHaveValue('');
  },
};
