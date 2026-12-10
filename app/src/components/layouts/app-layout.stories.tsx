import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { getSessionState, getToken, SessionState } from '@/lib/session';
import { appRoutes, LOCAL_OPTIONS } from '@/storybook/fixtures';
import { apiRequest, pending } from '@/storybook/mock-api';
import { AppLayout, SIDEBAR_COLLAPSED_KEY } from './app-layout';

const meta = {
  component: AppLayout,
  args: { contentSlot: <h1>The page</h1> },
  parameters: { api: appRoutes() },
} satisfies Meta<typeof AppLayout>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Finds a control on screen: the sidebar draws one and the narrow-screen bar another.
 *
 * @param canvasElement - The story's root.
 * @param role - Its role.
 * @param name - Its name.
 * @returns The one that is visible.
 */
async function visible(canvasElement: HTMLElement, role: string, name: string): Promise<HTMLElement> {
  const found = await within(canvasElement).findAllByRole(role, { name });
  const shown = found.find((element) => element.checkVisibility());
  if (shown === undefined) {
    throw new Error(`No ${role} "${name}" is visible`);
  }
  return shown;
}

export const LinksThePlacesAndSkills: Story = {
  play: async ({ canvasElement }) => {
    await expect(await visible(canvasElement, 'link', 'Settings')).toBeVisible();
    await expect(await visible(canvasElement, 'heading', 'The page')).toBeVisible();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

/** A phone's bar holds every place and action inside the screen, however narrow. */
export const FitsTheBarOnAPhone: Story = {
  globals: { viewport: { value: 'mobile1' } },
  play: async ({ canvasElement }) => {
    const bar = within(canvasElement).getByRole('banner');
    for (const width of [320, 390]) {
      bar.style.width = `${width}px`;
      const { right } = bar.getBoundingClientRect();
      const places = within(bar).getByRole('navigation', { name: 'Main' });
      const settings = within(bar).getByRole('link', { name: 'Settings' });
      const theme = within(bar).getByRole('button', { name: 'Theme' });
      await expect(settings.getBoundingClientRect().right).toBeLessThanOrEqual(places.getBoundingClientRect().right);
      await expect(theme.getBoundingClientRect().right).toBeLessThanOrEqual(right);
    }
  },
};

export const ListsTheSkillsOnAWideScreen: Story = {
  globals: { viewport: { value: 'desktop' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('link', { name: /commit-messages/ })).toBeVisible();
    await expect(canvas.getByRole('link', { name: /deploy/ })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'New skill' }));
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('dialog', { name: 'New skill' })).toBeVisible();
  },
};

/** The footer's button folds the sidebar to a rail of icons; the hotkey opens it again. */
export const CollapsesToARail: Story = {
  globals: { viewport: { value: 'desktop' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Collapse sidebar' }));
    // Folded: the button offers to unfold, and the footer's wider furniture is gone.
    await expect(await canvas.findByRole('button', { name: 'Expand sidebar' })).toBeVisible();
    expect(canvas.queryAllByText(/Serving 2 skills/)).toHaveLength(0);
    // The conventional chord opens it again, status and all.
    await userEvent.keyboard('{Control>}{b}{/Control}');
    await expect(await canvas.findByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await expect(await canvas.findAllByText(/Serving 2 skills/)).not.toHaveLength(0);
    // The fold is remembered; leave the next story the open sidebar.
    window.localStorage.removeItem(SIDEBAR_COLLAPSED_KEY);
  },
};

/** Signing out tells the server, and forgets the session. */
export const SignsOut: Story = {
  parameters: { api: appRoutes({ SignOut: { signOut: true } }) },
  play: async ({ canvasElement }) => {
    await waitFor(async () => userEvent.click(await visible(canvasElement, 'button', 'Sign out')));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('SignOut', {}));
    await waitFor(() => expect(getSessionState()).toBe(SessionState.Out));
    await expect(getToken()).toBeNull();
  },
};

/** Where whoever opens the app is signed in, there is no signing out. */
export const NothingToSignOutOf: Story = {
  parameters: { api: appRoutes({ SignInOptions: LOCAL_OPTIONS }) },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findAllByText(/Serving 2 skills/);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('SignInOptions', {}));
    await expect(within(canvasElement).queryByRole('button', { name: 'Sign out' })).toBeNull();
  },
};

export const Loading: Story = {
  globals: { viewport: { value: 'desktop' } },
  parameters: { api: appRoutes({ Skills: pending(), ServerStatus: pending() }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('status', { name: 'Loading the server status' })).toBeVisible();
  },
};
