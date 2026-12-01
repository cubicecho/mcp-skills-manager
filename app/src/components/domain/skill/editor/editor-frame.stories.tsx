import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { EditorFrame } from './editor-frame';

const meta = {
  component: EditorFrame,
  args: {
    path: 'docs/notes.md',
    onSave: fn(),
    onClose: fn(),
    saving: false,
    dirty: true,
    contentSlot: <p>The editor</p>,
  },
} satisfies Meta<typeof EditorFrame>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WithUnsavedEdits: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('docs/notes.md')).toBeVisible();
    await expect(canvas.getByText('The editor')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await expect(args.onSave).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: 'Close' }));
    await expect(args.onClose).toHaveBeenCalledOnce();
  },
};

export const NothingToSave: Story = {
  args: { dirty: false },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('button', { name: 'Save' })).toBeDisabled();
  },
};

export const Saving: Story = {
  args: { saving: true },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('button', { name: /^Sav/ })).toBeDisabled();
  },
};
