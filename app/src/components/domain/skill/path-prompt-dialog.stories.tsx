import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { PathPromptDialog } from './path-prompt-dialog';

const onSubmit = fn(async (_path: string) => {});

const meta = {
  component: PathPromptDialog,
  args: {
    prompt: { title: 'New file', label: 'Path', submitLabel: 'Create file', onSubmit },
    onClose: fn(),
  },
  beforeEach: () => {
    onSubmit.mockReset();
  },
} satisfies Meta<typeof PathPromptDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SubmitsACleanedPathAndCloses: Story = {
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: 'Path' }), '/docs/intro.md');
    await userEvent.click(body.getByRole('button', { name: 'Create file' }));
    await expect(onSubmit).toHaveBeenCalledWith('docs/intro.md');
    await expect(args.onClose).toHaveBeenCalled();
  },
};

export const RefusesAnEmptyValueAndOneTheCallerRejects: Story = {
  args: {
    prompt: {
      title: 'New file',
      label: 'Path',
      submitLabel: 'Create file',
      onSubmit,
      validate: (value: string) => (value.includes(' ') ? 'No spaces.' : undefined),
    },
  },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Create file' }));
    await expect(await body.findByText('Enter a path.')).toBeVisible();
    await userEvent.type(body.getByRole('textbox', { name: 'Path' }), 'bad name');
    await expect(await body.findByText('No spaces.')).toBeVisible();
    await expect(onSubmit).not.toHaveBeenCalled();
    await expect(args.onClose).not.toHaveBeenCalled();
  },
};

export const StaysOpenWhenTheRequestFails: Story = {
  beforeEach: () => {
    onSubmit.mockRejectedValue(new Error('exists'));
  },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: 'Path' }), 'a.md');
    await userEvent.click(body.getByRole('button', { name: 'Create file' }));
    await expect(onSubmit).toHaveBeenCalled();
    await expect(args.onClose).not.toHaveBeenCalled();
    await expect(body.getByRole('textbox', { name: 'Path' })).toHaveValue('a.md');
  },
};
