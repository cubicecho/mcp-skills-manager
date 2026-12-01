import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { SIGN_IN_OPTIONS } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { PairProviderForm } from './pair-provider-form';

const SETUP_URL = 'https://id.example.com#setup=x&name=Home';

const meta = {
  component: PairProviderForm,
  args: { onPaired: fn() },
  parameters: { api: { PairSso: { pairSso: SIGN_IN_OPTIONS.ssoSetup } } },
} satisfies Meta<typeof PairProviderForm>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Pairs: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole('textbox', { name: /Setup URL/ }), SETUP_URL);
    await userEvent.click(canvas.getByRole('button', { name: 'Add provider' }));
    await waitFor(() => expect(args.onPaired).toHaveBeenCalledOnce());
    // It holds a token, so nothing of it is left.
    await expect(canvas.getByRole('textbox', { name: /Setup URL/ })).toHaveValue('');
  },
};

export const NeedsAUrl: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Add provider' }));
    await expect(await canvas.findByText('Paste the setup URL.')).toBeVisible();
    await expect(apiRequest).not.toHaveBeenCalled();
  },
};

export const KeepsWhatWasPastedWhenItIsRefused: Story = {
  parameters: { api: { PairSso: apiError(HttpStatus.BadRequest, 'The setup URL has expired.') } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole('textbox', { name: /Setup URL/ }), SETUP_URL);
    await userEvent.click(canvas.getByRole('button', { name: 'Add provider' }));
    await expect(await canvas.findByText(/The setup URL has expired/)).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: /Setup URL/ })).toHaveValue(SETUP_URL);
  },
};
