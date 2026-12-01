import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { SESSION_STORAGE_KEY } from '@/lib/session';
import { appRoutes, SECOND_SKILL, SIGN_IN_OPTIONS, skillRow, WORKSPACE_ID } from '@/storybook/fixtures';
import { apiError, apiRequest, emitChange } from '@/storybook/mock-api';

/** Longer than the answers of a story's server take, in ms. */
const SETTLE_MS = 400;

/** What the server answers once the session has ended. */
const refused = () => apiError(HttpStatus.Unauthorized, 'Sign in first');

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

/** A session that is over by the time the app opens leaves nothing to keep open. */
export const AsksToSignIn: Story = {
  parameters: {
    route: '/workspaces',
    api: {
      ...appRoutes(),
      StateChanged: refused(),
      ServerStatus: refused(),
      Workspaces: refused(),
      WorkspaceSkills: refused(),
      Skills: refused(),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Sign in to MCP Skills', level: 1 })).toBeVisible();
    await expect(await canvas.findByRole('link', { name: 'Sign in with Home' })).toBeVisible();
    await expect(canvas.queryByRole('heading', { name: 'Workspaces' })).toBeNull();
  },
};

let hasEnded = false;

/** A session that ends mid-edit is asked for over the page, and what was typed is there after it. */
export const KeepsTheEditsWhenTheSessionEnds: Story = {
  beforeEach: () => {
    hasEnded = false;
  },
  parameters: {
    route: '/workspaces',
    api: appRoutes({
      UpdateWorkspace: () => (hasEnded ? refused() : { updateWorkspace: { id: WORKSPACE_ID } }),
      SignInOptions: SIGN_IN_OPTIONS,
    }),
  },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Edit Backend' }));
    const description = await body.findByRole('textbox', { name: 'Description' });
    await userEvent.clear(description);
    await userEvent.type(description, 'Typed before it ended');
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('ServerStatus', {}));
    hasEnded = true;
    await userEvent.click(body.getByRole('button', { name: 'Save' }));
    const dialog = await body.findByRole('dialog', { name: 'Sign in again' });
    const button = await within(dialog).findByRole('link', { name: 'Sign in with Home' });
    await expect(button).toHaveAttribute('target', '_blank');
    await userEvent.keyboard('{Escape}');
    await expect(dialog).toBeVisible();

    // The other tab signs in.
    hasEnded = false;
    window.localStorage.setItem(SESSION_STORAGE_KEY, 'another');
    window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY, newValue: 'another' }));
    await waitFor(() => expect(body.queryByRole('dialog', { name: 'Sign in again' })).toBeNull());
    await expect(body.getByRole('textbox', { name: 'Description' })).toHaveValue('Typed before it ended');
    await userEvent.click(body.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(body.queryByRole('textbox', { name: 'Description' })).toBeNull());
  },
};
