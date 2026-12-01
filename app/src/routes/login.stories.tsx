import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { forgetSession } from '@/lib/session';
import { appRoutes } from '@/storybook/fixtures';

const meta = {
  title: 'routes/login',
  beforeEach: () => forgetSession(),
  parameters: { route: '/login', api: appRoutes() },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const AsksToSignIn: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('link', { name: 'Sign in with Home' })).toBeVisible();
    await expect(canvas.queryByRole('navigation', { name: 'Main' })).toBeNull();
  },
};

export const SaysItFailed: Story = {
  parameters: { route: '/login?error=sign_in_failed' },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText('Signing in didn’t finish')).toBeVisible();
  },
};
