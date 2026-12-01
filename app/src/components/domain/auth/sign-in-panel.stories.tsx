import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { forgetSession, getToken } from '@/lib/session';
import { takeSignIn } from '@/lib/sign-in-return';
import { LOCAL_OPTIONS, NEW_SERVER_OPTIONS, SIGN_IN_OPTIONS } from '@/storybook/fixtures';
import { apiError, apiRequest, pending } from '@/storybook/mock-api';
import { SignInPanel } from './sign-in-panel';

const meta = {
  component: SignInPanel,
  beforeEach: () => forgetSession(),
  parameters: { api: { SignInOptions: SIGN_IN_OPTIONS } },
} satisfies Meta<typeof SignInPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OffersTheProviders: Story = {
  play: async ({ canvasElement }) => {
    const link = await within(canvasElement).findByRole('link', { name: 'Sign in with Home' });
    await expect(link).toHaveAttribute('href', '#sign-in-with-home');
    await expect(link).not.toHaveAttribute('target');
  },
};

/** Over a page, it opens in a tab of its own, which then knows to send the reader back. */
export const LeavesThePageOpen: Story = {
  args: { isOverPage: true },
  play: async ({ canvasElement }) => {
    const link = await within(canvasElement).findByRole('link', { name: 'Sign in with Home' });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener');
    // Without following it.
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    await userEvent.click(link);
    await expect(takeSignIn()).toMatchObject({ isForAnotherTab: true });
    await expect(takeSignIn()).toBeNull();
  },
};

export const SignsInAtOnceWhereNobodyIsAsked: Story = {
  parameters: { api: { SignInOptions: LOCAL_OPTIONS, SignInLocally: { signInLocally: { token: 'made-up' } } } },
  play: async () => {
    await waitFor(() => expect(getToken()).toBe('made-up'));
    await expect(apiRequest.mock.calls.filter(([key]) => key === 'SignInLocally')).toHaveLength(1);
  },
};

export const SaysWhySigningInFailed: Story = {
  parameters: {
    api: { SignInOptions: LOCAL_OPTIONS, SignInLocally: apiError(HttpStatus.Forbidden, 'Not from here') },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Not from here')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(apiRequest.mock.calls.filter(([key]) => key === 'SignInLocally')).toHaveLength(2));
  },
};

export const SetsANewServerUp: Story = {
  parameters: { api: { SignInOptions: NEW_SERVER_OPTIONS, PairSso: { pairSso: SIGN_IN_OPTIONS.ssoSetup } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole('textbox', { name: /Setup URL/ }), ' https://id.example.com#setup=x ');
    await userEvent.click(canvas.getByRole('button', { name: 'Add provider' }));
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith('PairSso', { setupUrl: 'https://id.example.com#setup=x' }),
    );
  },
};

export const NobodyCanSignIn: Story = {
  parameters: {
    api: {
      SignInOptions: { ...NEW_SERVER_OPTIONS, ssoSetup: { ...NEW_SERVER_OPTIONS.ssoSetup, canPair: false } },
    },
  },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText('Nobody can sign in yet')).toBeVisible();
  },
};

export const CannotBeRead: Story = {
  parameters: { api: { SignInOptions: apiError(HttpStatus.Forbidden, 'Set APP_URL to the address you open it at.') } },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/Set APP_URL/)).toBeVisible();
  },
};

export const Loading: Story = {
  parameters: { api: { SignInOptions: pending() } },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('status', { name: 'Loading how to sign in' })).toBeVisible();
  },
};
