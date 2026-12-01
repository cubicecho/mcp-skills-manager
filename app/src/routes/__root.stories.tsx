import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import { appRoutes, SECOND_SKILL, skillRow } from '@/storybook/fixtures';
import { apiError, apiRequest, emitChange } from '@/storybook/mock-api';

/** Longer than the answers of a story's server take, in ms. */
const SETTLE_MS = 400;

let hasThird = false;

const meta = {
  title: 'routes/root',
  beforeEach: () => {
    hasThird = false;
  },
  parameters: {
    route: '/',
    api: appRoutes({
      Skills: () => ({
        skills: [
          skillRow(),
          SECOND_SKILL,
          ...(hasThird ? [skillRow({ id: '01980000-0000-7000-8000-000000000003', name: 'third' })] : []),
        ],
      }),
    }),
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ShowsThePageInTheFrame: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Skills', level: 1 })).toBeVisible();
    await expect(canvas.getAllByRole('navigation', { name: 'Main' }).some((nav) => nav.checkVisibility())).toBe(true);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

/** What another client changed shows by itself. */
export const FollowsTheServer: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('row', { name: /deploy/ });
    await expect(canvas.queryByRole('row', { name: /third/ })).toBeNull();
    hasThird = true;
    await waitFor(() => {
      emitChange({ skills: true });
      expect(canvas.getByRole('row', { name: /third/ })).toBeVisible();
    });
  },
};

/** Only what a change is about is fetched again. */
export const FetchesOnlyWhatChanged: Story = {
  parameters: { route: '/settings' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('switch', { name: 'Allow agents to author skills' });
    // The stream's opening has everything fetched once more; let that settle.
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    apiRequest.mockClear();
    emitChange({ settings: true });
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('Settings', {}));
    await expect(apiRequest).not.toHaveBeenCalledWith('Skills', expect.anything());
  },
};

export const AsksForATokenWhenRefused: Story = {
  parameters: {
    route: '/',
    api: {
      ...appRoutes(),
      StateChanged: apiError(HttpStatus.Unauthorized, 'Not authenticated'),
      Skills: apiError(HttpStatus.Unauthorized, 'Not authenticated'),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Authentication required' })).toBeVisible();
    await expect(canvas.queryByRole('heading', { name: 'Skills' })).toBeNull();
  },
};
