import { ApiErrorCode, HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { strToU8, zipSync } from 'fflate';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { skillRow } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID } from '@/test/fixtures';
import { UPLOAD_SKILL_FORM_ID, UploadSkillForm } from './upload-skill-form';

const ROUTE = 'POST /api/skills/import';
const UPLOADED = { id: A_SKILL_ID, name: 'my-skill', version: 1 };

const meta = {
  component: UploadSkillForm,
  args: { onStatusChange: fn(), onImported: fn() },
  render: (args) => (
    <>
      <UploadSkillForm {...args} />
      <button type="submit" form={UPLOAD_SKILL_FORM_ID}>
        Import skill
      </button>
    </>
  ),
  parameters: { api: { [ROUTE]: UPLOADED } },
} satisfies Meta<typeof UploadSkillForm>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Picks a file named "My Skill", and waits for the form to take it. */
async function pickFile(canvasElement: HTMLElement, file: File) {
  const canvas = within(canvasElement);
  await canvas.findByRole('button', { name: 'Choose .md or .zip' });
  const input = canvasElement.querySelector<HTMLInputElement>('input[accept]');
  if (input === null) {
    throw new Error('The picker has no file input');
  }
  await userEvent.upload(input, file);
  await expect(await canvas.findByRole('textbox', { name: 'Skill id' })).toHaveValue('my-skill');
  return canvas;
}

/** Picks a Markdown file. */
function pickMarkdown(canvasElement: HTMLElement) {
  return pickFile(canvasElement, new File(['# Hello\n'], 'My Skill.md', { type: 'text/markdown' }));
}

export const ImportsAPickedFile: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = await pickMarkdown(canvasElement);
    await expect(canvas.getByText('My Skill.md')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Import skill' }));
    await expect(await canvas.findByText('Navigated to /skills/my-skill')).toBeVisible();
    await expect(args.onImported).toHaveBeenCalled();
    await expect(apiRequest).toHaveBeenCalledWith(ROUTE, expect.objectContaining({ name: 'my-skill', format: 'file' }));
  },
};

export const ListsSkillMdFirst: Story = {
  play: async ({ canvasElement }) => {
    const archive = zipSync({
      'a.md': strToU8('a'),
      'docs/SKILL.md': strToU8('nested'),
      'SKILL.md': strToU8('# Hello'),
    });
    const canvas = await pickFile(canvasElement, new File([archive], 'My Skill.zip', { type: 'application/zip' }));
    const rows = within(canvas.getByRole('list', { name: 'Files in the upload' })).getAllByRole('listitem');
    await expect(rows).toHaveLength(4);
    await expect(rows[0]).toHaveTextContent(/^SKILL\.md$/);
    await expect(rows[1]).toHaveTextContent(/^docs/);
  },
};

/** The skill that has the name is replaced only when asked, as the one it was when the question was put. */
export const OffersToReplace: Story = {
  parameters: {
    api: {
      [ROUTE]: ({ replace }: { replace?: boolean }) =>
        replace ? UPLOADED : apiError(HttpStatus.Conflict, 'taken', ApiErrorCode.SkillExists),
      SkillByName: { skill: skillRow({ name: 'my-skill', version: 3 }) },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = await pickMarkdown(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Import skill' }));
    await expect(await canvas.findByText('There is already a skill named "my-skill"')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Replace it' }));
    await expect(await canvas.findByText('Navigated to /skills/my-skill')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith(
      ROUTE,
      expect.objectContaining({ replace: true, skillId: A_SKILL_ID, baseVersion: 3 }),
    );
  },
};

export const TakesTheOfferBackForAnotherName: Story = {
  parameters: {
    api: {
      [ROUTE]: apiError(HttpStatus.Conflict, 'taken', ApiErrorCode.SkillExists),
      SkillByName: { skill: skillRow({ name: 'my-skill' }) },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = await pickMarkdown(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Import skill' }));
    await canvas.findByRole('button', { name: 'Replace it' });
    await userEvent.type(canvas.getByRole('textbox', { name: 'Skill id' }), '-2');
    await waitFor(() => expect(canvas.queryByRole('button', { name: 'Replace it' })).toBeNull());
  },
};
