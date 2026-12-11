import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { appRoutes } from '@/storybook/fixtures';
import { apiError, pending } from '@/storybook/mock-api';

const meta = { title: 'routes/skills', parameters: { route: '/', api: appRoutes() } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ListsTheSkills: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('row', { name: /commit-messages/ })).toBeVisible();
    await expect(canvas.getByText(/\/mcp$/)).toBeVisible();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const FiltersAndClears: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole('searchbox', { name: 'Search skills' }), 'deploy');
    await waitFor(() => expect(canvas.queryByRole('row', { name: /commit-messages/ })).toBeNull());
    await expect(canvas.getByText('1 of 2 skills')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }));
    await expect(await canvas.findByRole('row', { name: /commit-messages/ })).toBeVisible();
  },
};

export const NothingMatches: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole('searchbox', { name: 'Search skills' }), 'zzz');
    await expect(await canvas.findByText('No skills match your filters')).toBeVisible();
  },
};

export const OpensTheBackupDialog: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Backup' }));
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'Server backup' }),
    ).toBeVisible();
  },
};

export const NoSkillsYet: Story = {
  parameters: { api: appRoutes({ Skills: { skills: [] } }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('No skills yet')).toBeVisible();
    await expect(canvas.queryByRole('searchbox')).toBeNull();
    const [first] = canvas.getAllByRole('button', { name: 'New skill' });
    await userEvent.click(first as HTMLElement);
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'New skill' }),
    ).toBeVisible();
  },
};

export const Loading: Story = {
  parameters: { api: appRoutes({ Skills: pending() }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('heading', { name: 'Skills', level: 1 });
    await expect(canvas.queryByRole('table')).toBeNull();
    await expect(canvas.queryByText('No skills yet')).toBeNull();
  },
};

export const Failed: Story = {
  parameters: { api: appRoutes({ Skills: apiError(HttpStatus.BadRequest, 'The database is away') }) },
  play: async ({ canvasElement }) => {
    const shown = await within(canvasElement).findAllByText('The database is away');
    await expect(shown.some((line) => line.checkVisibility())).toBe(true);
  },
};
