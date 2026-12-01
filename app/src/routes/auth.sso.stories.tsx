import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import { forgetSession, getToken } from '@/lib/session';
import { noteSignIn, takeSignIn } from '@/lib/sign-in-return';
import { appRoutes } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';

const meta = {
  title: 'routes/auth-sso',
  beforeEach: () => {
    forgetSession();
    noteSignIn(false);
  },
  parameters: {
    route: '/auth/sso?token=one-time',
    api: appRoutes({ VerifySignIn: { verifySignIn: { token: 'made-up' } } }),
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const OpensTheApp: Story = {
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('heading', { name: 'Skills', level: 1 })).toBeVisible();
    await expect(getToken()).toBe('made-up');
    await expect(apiRequest.mock.calls.filter(([key]) => key === 'VerifySignIn')).toEqual([
      ['VerifySignIn', { token: 'one-time' }],
    ]);
  },
};

/** The app is open in another tab, with edits, so it is not opened again. */
export const SendsTheReaderBackToTheirTab: Story = {
  beforeEach: () => noteSignIn(true),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/your edits are still there/)).toBeVisible();
    await waitFor(() => expect(getToken()).toBe('made-up'));
  },
};

export const ItsTokenIsSpent: Story = {
  parameters: { api: appRoutes({ VerifySignIn: apiError(HttpStatus.BadRequest, 'Expired') }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Signing in didn’t finish' })).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Back to sign-in' })).toHaveAttribute('href', '/login');
    await expect(getToken()).toBeNull();
  },
};

export const ItHasNone: Story = {
  parameters: { route: '/auth/sso' },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('heading', { name: 'Signing in didn’t finish' })).toBeVisible();
    await expect(apiRequest).not.toHaveBeenCalledWith('VerifySignIn', expect.anything());
  },
};

/** Somebody else's sign-in, sent as a link, would sign the reader in as them. */
export const ItWasNotStartedHere: Story = {
  beforeEach: () => {
    takeSignIn();
  },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/in the browser it was started in/)).toBeVisible();
    await expect(apiRequest).not.toHaveBeenCalledWith('VerifySignIn', expect.anything());
    await expect(getToken()).toBeNull();
  },
};
