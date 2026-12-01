import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { LOCAL_OPTIONS, SIGN_IN_OPTIONS } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';
import { SignInSetupCard } from './sign-in-setup-card';

const { ssoSetup } = SIGN_IN_OPTIONS;

const meta = {
  component: SignInSetupCard,
  parameters: {
    api: { SignInOptions: SIGN_IN_OPTIONS, UnpairSso: { unpairSso: { ...ssoSetup, providers: [] } } },
  },
} satisfies Meta<typeof SignInSetupCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TheAdminChangesIt: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByText('https://id.example.com')).toBeVisible();
    await expect(body.getByRole('button', { name: 'Copy the redirect URI of Home' })).toBeEnabled();
    await expect(body.getByRole('textbox', { name: /Setup URL/ })).toBeVisible();
    await userEvent.click(body.getByRole('button', { name: 'Remove Home' }));
    await userEvent.click(await body.findByRole('button', { name: 'Remove provider' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('UnpairSso', { id: 'home' }));
  },
};

export const OthersSeeIt: Story = {
  parameters: {
    api: {
      SignInOptions: {
        ...SIGN_IN_OPTIONS,
        ssoSetup: {
          ...ssoSetup,
          canPair: false,
          providers: ssoSetup.providers.map((provider) => ({ ...provider, issuer: null })),
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/Only the admin can change it/)).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Remove Home' })).toBeNull();
    await expect(canvas.queryByRole('textbox', { name: /Setup URL/ })).toBeNull();
  },
};

export const SetByTheEnvironment: Story = {
  parameters: {
    api: {
      SignInOptions: {
        ...SIGN_IN_OPTIONS,
        ssoSetup: { ...ssoSetup, providers: ssoSetup.providers.map((provider) => ({ ...provider, source: 'ENV' })) },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/Set by OIDC_ISSUER/)).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Remove Home' })).toBeNull();
  },
};

export const NothingWhereNobodyIsAsked: Story = {
  parameters: { api: { SignInOptions: LOCAL_OPTIONS } },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('SignInOptions', {}));
    await waitFor(() => expect(within(canvasElement).queryByText('Sign-in')).toBeNull());
  },
};
