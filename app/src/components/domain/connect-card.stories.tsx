import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { ConnectCard } from './connect-card';

const ENDPOINT = 'http://localhost:3000/mcp';

const meta = {
  component: ConnectCard,
  args: { endpoint: ENDPOINT, label: 'all skills', description: 'Point an MCP client here.' },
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
