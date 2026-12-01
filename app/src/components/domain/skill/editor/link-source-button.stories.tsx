import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { SOURCE_ROW, skillRow } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID, aSkill } from '@/test/fixtures';
import { LinkSourceButton } from './link-source-button';

const meta = {
  component: LinkSourceButton,
  args: { skill: aSkill({ name: 'my-skill', version: 3 }) },
  parameters: { api: { LinkSkillSource: { linkSkillSource: skillRow({ source: SOURCE_ROW }) } } },
} satisfies Meta<typeof LinkSourceButton>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens the dialog. */
async function openDialog(canvasElement: HTMLElement) {
  const body = within(canvasElement.ownerDocument.body);
  await userEvent.click(await body.findByRole('button', { name: 'Link to Git source' }));
  await expect(await body.findByText('The content of "my-skill" is replaced')).toBeVisible();
  return body;
}

export const WaitsForAValidSource: Story = {
  play: async ({ canvasElement }) => {
    const body = await openDialog(canvasElement);
    await expect(body.getByRole('button', { name: 'Link & replace' })).toBeDisabled();
    await userEvent.type(body.getByRole('textbox', { name: /^Repository URL/ }), 'https://user:pass@github.com/o/r');
    await expect(await body.findByText(/without embedded credentials/)).toBeVisible();
    await expect(body.getByRole('button', { name: 'Link & replace' })).toBeDisabled();
  },
};

export const LinksAPastedFolder: Story = {
  play: async ({ canvasElement }) => {
    const body = await openDialog(canvasElement);
    await userEvent.click(body.getByRole('textbox', { name: /^Repository URL/ }));
    await userEvent.paste('https://github.com/cubicecho/cubeui/tree/main/skills/cubeui');
    await userEvent.click(await body.findByRole('button', { name: 'Link & replace' }));
    await expect(await body.findByText('Linked — content replaced from the repo')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('LinkSkillSource', {
      id: A_SKILL_ID,
      source: { repo: 'https://github.com/cubicecho/cubeui', ref: 'main', path: 'skills/cubeui' },
      baseVersion: 3,
    });
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
  },
};

export const StartsEmptyAgainAfterCancel: Story = {
  play: async ({ canvasElement }) => {
    const body = await openDialog(canvasElement);
    await userEvent.type(body.getByRole('textbox', { name: /^Branch or tag/ }), 'main');
    await userEvent.click(body.getByRole('button', { name: 'Cancel' }));
    // What was typed is guarded, so cancelling asks first.
    await userEvent.click(await body.findByRole('button', { name: /Discard/ }));
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
    await openDialog(canvasElement);
    await expect(body.getByRole('textbox', { name: /^Branch or tag/ })).toHaveValue('');
  },
};
