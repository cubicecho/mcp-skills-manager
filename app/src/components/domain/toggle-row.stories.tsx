import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { ToggleRow } from './toggle-row';

const meta = {
  component: ToggleRow,
  args: { title: 'Advertise', description: 'Announced over mDNS.', checked: false, onCheckedChange: fn() },
} satisfies Meta<typeof ToggleRow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NamedAndDescribedByItsRow: Story = {
  play: async ({ args, canvasElement }) => {
    const toggle = await within(canvasElement).findByRole('switch', { name: 'Advertise' });
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toHaveAccessibleDescription('Announced over mDNS.');
    await userEvent.click(toggle);
    await expect(args.onCheckedChange).toHaveBeenCalledWith(true);
  },
};

export const On: Story = {
  args: { checked: true },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('switch', { name: 'Advertise' })).toBeChecked();
  },
};

export const BeingSaved: Story = {
  args: { disabled: true },
  play: async ({ args, canvasElement }) => {
    const toggle = await within(canvasElement).findByRole('switch', { name: 'Advertise' });
    await expect(toggle).toBeDisabled();
    await userEvent.click(toggle, { pointerEventsCheck: 0 });
    await expect(args.onCheckedChange).not.toHaveBeenCalled();
  },
};
