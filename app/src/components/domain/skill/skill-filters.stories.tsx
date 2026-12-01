import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { NO_FILTERS } from '@/lib/skill-list';
import { SkillFilters } from './skill-filters';

const meta = {
  component: SkillFilters,
  args: {
    filters: NO_FILTERS,
    tags: ['git', 'ops'],
    onChange: fn(),
    status: undefined,
    isFiltered: false,
    onClear: fn(),
  },
} satisfies Meta<typeof SkillFilters>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NothingFiltered: Story = {
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(body.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    await userEvent.click(await body.findByRole('combobox', { name: 'Filter by tag' }));
    await userEvent.click(await body.findByRole('option', { name: 'ops' }));
    await expect(args.onChange).toHaveBeenCalledWith({ tag: 'ops' });
    // The closing list hides the page from assistive technology, which axe would report.
    await waitFor(() => expect(canvasElement.querySelector('[aria-hidden="true"] input')).toBeNull());
  },
};

export const Filtered: Story = {
  args: { filters: { ...NO_FILTERS, query: 'commit' }, isFiltered: true, status: '1 of 2 skills' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('1 of 2 skills')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }));
    await expect(args.onClear).toHaveBeenCalledOnce();
  },
};

export const NoTags: Story = {
  args: { tags: [] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('combobox', { name: 'Filter by scope' });
    await expect(canvas.queryByRole('combobox', { name: 'Filter by tag' })).toBeNull();
  },
};
