import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { ME, MY_SESSIONS, OTHER_SKILL_ID } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';
import { SessionsCard } from './sessions-card';

const meta = {
  component: SessionsCard,
  parameters: {
    api: {
      Me: ME,
      MySessions: MY_SESSIONS,
      EndSession: { endSession: OTHER_SKILL_ID },
      EndOtherSessions: { endOtherSessions: true },
    },
  },
} satisfies Meta<typeof SessionsCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const EndsOne: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByText('Signed in as Ada, the admin.')).toBeVisible();
    await expect(await body.findByText('This one')).toBeVisible();
    await userEvent.click(body.getByRole('button', { name: 'Sign this browser out' }));
    await userEvent.click(await body.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('EndSession', { id: OTHER_SKILL_ID }));
  },
};

export const EndsTheOthers: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Sign out elsewhere' }));
    const dialog = await body.findByRole('alertdialog').catch(() => body.findByRole('dialog'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign out elsewhere' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('EndOtherSessions', {}));
  },
};

export const OnlyThisOne: Story = {
  parameters: {
    api: {
      Me: { me: { ...ME.me, name: null, role: 'USER' } },
      MySessions: { mySessions: MY_SESSIONS.mySessions.filter((session) => session.isCurrent) },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Signed in as ada@example.com.')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Sign out elsewhere' })).toBeNull();
  },
};
