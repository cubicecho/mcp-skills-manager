import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { LOCAL_OPTIONS, SIGN_IN_OPTIONS } from '@/storybook/fixtures';
import { ConnectCard } from './connect-card';

const ENDPOINT = 'http://localhost:3000/mcp';

const meta = {
  component: ConnectCard,
  args: { endpoint: ENDPOINT, label: 'all skills', description: 'Point an MCP client here.' },
  parameters: { api: { SignInOptions: SIGN_IN_OPTIONS } },
} satisfies Meta<typeof ConnectCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OffersTheEndpointToCopy: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Connect: all skills')).toBeVisible();
    await expect(canvas.getByText(ENDPOINT)).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Copy endpoint URL' })).toBeEnabled();
  },
};

export const SaysHowToConnectWithAKey: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
    await expect(canvas.getByText(/--header "Authorization: Bearer <API key>"/)).toBeVisible();
  },
};

export const AsksForNoKeyOnThisComputer: Story = {
  parameters: { api: { SignInOptions: LOCAL_OPTIONS } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/asks agents for no key/)).toBeVisible();
    await expect(canvas.queryByText(/--header/)).toBeNull();
  },
};
