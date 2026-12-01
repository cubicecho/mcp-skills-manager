import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { queryKeys } from '@/lib/query-keys';
import { appRoutes, STATUS } from '@/storybook/fixtures';
import { apiError, pending } from '@/storybook/mock-api';
import { storyClient } from '@/storybook/providers';
import { ServerStats } from './server-stats';

const meta = { component: ServerStats, parameters: { api: appRoutes() } } satisfies Meta<typeof ServerStats>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SaysWhatIsServed: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Serving 2 skills')).toBeVisible();
    // 4 loads of the one skill and none of the other.
    await expect(await canvas.findByText('1 workspace · 4 loads')).toBeVisible();
    await expect(canvas.getByText(/^v4\.5\.1 · up/)).toBeVisible();
  },
};

export const Loading: Story = {
  parameters: { api: appRoutes({ ServerStatus: pending() }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('status', { name: 'Loading the server status' })).toBeVisible();
  },
};

export const Unreachable: Story = {
  parameters: { api: appRoutes({ ServerStatus: apiError(HttpStatus.ServiceUnavailable, 'down') }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Server unreachable')).toBeVisible();
    await expect(canvas.queryByText(/1 workspace/)).toBeNull();
  },
};

let isDown = false;

/** A poll that fails keeps the last figures it fetched; they are not what the server is serving now. */
export const UnreachableAfterItAnswered: Story = {
  beforeEach: () => {
    isDown = false;
  },
  parameters: {
    api: appRoutes({
      ServerStatus: () => (isDown ? apiError(HttpStatus.ServiceUnavailable, 'down') : { serverStatus: STATUS }),
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('Serving 2 skills');
    isDown = true;
    await storyClient.current?.refetchQueries({ queryKey: queryKeys.status });
    await expect(await canvas.findByText('Server unreachable')).toBeVisible();
    await expect(canvas.queryByText(/1 workspace/)).toBeNull();
  },
};
