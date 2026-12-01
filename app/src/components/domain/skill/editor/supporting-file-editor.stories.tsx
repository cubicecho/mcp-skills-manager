import { ApiErrorCode, HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { fileContent, skillRow } from '@/storybook/fixtures';
import { apiError, apiRequest, pending } from '@/storybook/mock-api';
import { A_SKILL_ID } from '@/test/fixtures';
import { SupportingFileEditor } from './supporting-file-editor';

const PATH = 'docs/notes.md';

const meta = {
  component: SupportingFileEditor,
  args: { skillId: A_SKILL_ID, path: PATH, onClose: fn(), onGone: fn() },
  parameters: {
    api: {
      SkillFileContent: fileContent(),
      WriteSkillFile: { writeSkillFile: skillRow({ version: 4 }) },
    },
  },
} satisfies Meta<typeof SupportingFileEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Saves: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const box = await body.findByRole('textbox', { name: PATH });
    await userEvent.clear(box);
    await userEvent.type(box, 'Short');
    await userEvent.click(body.getByRole('button', { name: 'Save' }));
    await expect(await body.findByText(`Saved ${PATH}`)).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('WriteSkillFile', {
      id: A_SKILL_ID,
      input: { path: PATH, content: 'Short', baseVersion: 3 },
    });
  },
};

export const Loading: Story = {
  parameters: { api: { SkillFileContent: pending() } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('status')).toBeVisible();
    await expect(canvas.queryByRole('textbox')).toBeNull();
  },
};

export const BinaryIsNotEdited: Story = {
  parameters: { api: { SkillFileContent: fileContent({ binary: true, encoding: 'base64', size: 3 }) } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/binary \(3 B\) and cannot be edited here/)).toBeVisible();
    await expect(canvas.queryByRole('textbox')).toBeNull();
  },
};

let reads = 0;

export const AsksWhenSomeoneElseDeletedIt: Story = {
  beforeEach: () => {
    reads = 0;
  },
  parameters: {
    api: {
      SkillFileContent: () => {
        reads += 1;
        return reads === 1 ? fileContent() : apiError(HttpStatus.NotFound, `No file "${PATH}"`);
      },
      WriteSkillFile: apiError(HttpStatus.Conflict, 'changed', ApiErrorCode.StaleEdit),
      SkillById: { skill: skillRow({ version: 6, files: [] }) },
    },
  },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: PATH }), ' more');
    await userEvent.click(body.getByRole('button', { name: 'Save' }));
    await expect(await body.findByRole('dialog', { name: 'Someone else deleted this' })).toBeVisible();
    await userEvent.click(body.getByRole('button', { name: 'Take theirs' }));
    await expect(args.onGone).toHaveBeenCalled();
  },
};
