import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { DeleteButton } from './delete-button';

const meta = {
  component: DeleteButton,
  args: { name: 'notes', title: 'Delete skill "notes"?', description: 'It is gone for good.', onConfirm: fn() },
} satisfies Meta<typeof DeleteButton>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AsksFirst: Story = {
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Delete notes' }));
    await expect(await body.findByText('It is gone for good.')).toBeVisible();
    await userEvent.click(body.getByRole('button', { name: 'Cancel' }));
    await expect(args.onConfirm).not.toHaveBeenCalled();

    await userEvent.click(await body.findByRole('button', { name: 'Delete notes' }));
    await userEvent.click(await body.findByRole('button', { name: 'Delete' }));
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
};
