import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { acceptSession, forgetSession, getToken, refuseSession } from '@/lib/session';
import { LOCAL_OPTIONS, SIGN_IN_OPTIONS } from '@/storybook/fixtures';
import { apiError } from '@/storybook/mock-api';
import { SignInGate } from './sign-in-gate';

/** The app, with something typed into it. */
const APP = <input aria-label="The app" />;

const meta = {
  component: SignInGate,
  args: { contentSlot: APP },
  parameters: { api: { SignInOptions: SIGN_IN_OPTIONS } },
} satisfies Meta<typeof SignInGate>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ShowsTheAppToSomeoneSignedIn: Story = {
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('textbox', { name: 'The app' })).toBeVisible();
  },
};

export const AsksSomeoneWhoIsNot: Story = {
  beforeEach: () => forgetSession(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('link', { name: 'Sign in with Home' })).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'The app' })).toBeNull();
  },
};

/** Where nobody is asked, a session that ends is started anew, with the app left as it was. */
export const SignsInAgainByItself: Story = {
  parameters: { api: { SignInOptions: LOCAL_OPTIONS, SignInLocally: { signInLocally: { token: 'anew' } } } },
  play: async ({ canvasElement }) => {
    const box = await within(canvasElement).findByRole('textbox', { name: 'The app' });
    await userEvent.type(box, 'typed');
    acceptSession();
    refuseSession(getToken());
    await waitFor(() => expect(getToken()).toBe('anew'));
    await expect(box).toBeInTheDocument();
    await expect(box).toHaveValue('typed');
  },
};

/** A refusal of an older session says nothing about the one there is. */
export const IgnoresARefusalOfAnOlderSession: Story = {
  parameters: { api: { SignInOptions: apiError(HttpStatus.NotFound, 'unused') } },
  play: async ({ canvasElement }) => {
    const box = await within(canvasElement).findByRole('textbox', { name: 'The app' });
    acceptSession();
    refuseSession('an-older-one');
    await expect(within(canvasElement.ownerDocument.body).queryByRole('dialog')).toBeNull();
    await expect(box).toBeVisible();
  },
};
