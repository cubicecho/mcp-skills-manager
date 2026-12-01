import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { TextDiff } from './text-diff';

const meta = {
  component: TextDiff,
  args: { label: 'Body', before: 'a\nb\nc', after: 'a\nB\nc' },
} satisfies Meta<typeof TextDiff>;
export default meta;
type Story = StoryObj<typeof meta>;

/** What changed is said in words too, not by colour alone. */
export const MarksEachLine: Story = {
  play: async ({ canvasElement }) => {
    const diff = await within(canvasElement).findByRole('region', { name: 'Body' });
    await expect(diff).toHaveTextContent('Removed: b');
    await expect(diff).toHaveTextContent('Added: B');
  },
};

export const ALongLineScrollsInside: Story = {
  args: { after: 'x'.repeat(2000) },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole('region', { name: 'Body' });
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};
