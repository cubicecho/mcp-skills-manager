import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { ConflictDialog } from './conflict-dialog';

const meta = {
  component: ConflictDialog,
  args: {
    fields: [{ label: 'Body', mine: '# Mine\nsame', theirs: '# Theirs\nsame' }],
    saving: false,
    onKeepMine: fn(),
    onTakeTheirs: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof ConflictDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ShowsBothSides: Story = {
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('dialog', { name: 'Someone else changed this' })).toBeVisible();
    const diff = body.getByRole('region', { name: 'Body: theirs against yours' });
    await expect(diff).toHaveTextContent('Removed: # Theirs');
    await expect(diff).toHaveTextContent('Added: # Mine');
    await userEvent.click(body.getByRole('button', { name: 'Keep mine' }));
    await expect(args.onKeepMine).toHaveBeenCalledOnce();
    await userEvent.click(body.getByRole('button', { name: 'Take theirs' }));
    await expect(args.onTakeTheirs).toHaveBeenCalledOnce();
    await userEvent.click(body.getByRole('button', { name: 'Keep editing' }));
    await expect(args.onClose).toHaveBeenCalledOnce();
  },
};

export const TheirsIsDeleted: Story = {
  args: { isDeleted: true, fields: [{ label: 'a.md', mine: 'kept', theirs: '' }] },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('dialog', { name: 'Someone else deleted this' })).toBeVisible();
    await expect(body.getByRole('region', { name: /^a\.md/ })).toHaveTextContent('Added: kept');
  },
};

export const Saving: Story = {
  args: { saving: true },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('button', { name: 'Keep mine' })).toBeDisabled();
    await expect(body.getByRole('button', { name: 'Take theirs' })).toBeDisabled();
    await expect(body.getByRole('button', { name: 'Keep editing' })).toBeEnabled();
  },
};

export const NoConflict: Story = {
  args: { fields: undefined },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement.ownerDocument.body).queryByRole('dialog')).toBeNull();
  },
};
