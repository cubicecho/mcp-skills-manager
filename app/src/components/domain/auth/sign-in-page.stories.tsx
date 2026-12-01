import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { forgetSession } from '@/lib/session';
import { NEW_SERVER_OPTIONS, SIGN_IN_OPTIONS } from '@/storybook/fixtures';
import { SignInPage } from './sign-in-page';

const meta = {
  component: SignInPage,
  beforeEach: () => forgetSession(),
  parameters: { api: { SignInOptions: SIGN_IN_OPTIONS } },
} satisfies Meta<typeof SignInPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AsksToSignIn: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Sign in to MCP Skills', level: 1 })).toBeVisible();
    await expect(canvas.queryByText('Signing in didn’t finish')).toBeNull();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const SaysItDidNotFinish: Story = {
  args: { hasFailed: true },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText('Signing in didn’t finish')).toBeVisible();
  },
};

export const ANewServer: Story = {
  parameters: { api: { SignInOptions: NEW_SERVER_OPTIONS } },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/the first to sign in runs it/)).toBeVisible();
  },
};
