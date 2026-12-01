import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { ThemeMenu } from './theme-menu';

const meta = { component: ThemeMenu } satisfies Meta<typeof ThemeMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ChoosesATheme: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: 'Theme' }));
    await userEvent.click(await body.findByRole('menuitemradio', { name: 'Dark' }));
    // The closing menu hides the rest from assistive technology for a moment.
    await userEvent.click(await body.findByRole('button', { name: 'Theme' }));
    await expect(await body.findByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
    // Every story shares the page, and with it the choice.
    await userEvent.click(body.getByRole('menuitemradio', { name: 'System' }));
  },
};
