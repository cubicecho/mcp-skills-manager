import { ApiErrorCode, HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { skillRow } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { A_SKILL_ID, aSkill } from '@/test/fixtures';
import { SkillBodyEditor } from './skill-body-editor';

const meta = {
  component: SkillBodyEditor,
  args: { skill: aSkill({ description: 'Old', body: '# Old', version: 3 }), onClose: fn() },
  parameters: {
    api: {
      Skills: { skills: [skillRow({ tags: ['git', 'ops'] })] },
      UpdateSkill: { updateSkill: skillRow({ description: 'New', body: '# Old', tags: [], version: 4 }) },
    },
  },
} satisfies Meta<typeof SkillBodyEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Types a new description and saves. */
async function editAndSave(canvasElement: HTMLElement) {
  const body = within(canvasElement.ownerDocument.body);
  const description = await body.findByRole('textbox', { name: 'Description' });
  await userEvent.clear(description);
  await userEvent.type(description, 'New');
  await userEvent.click(body.getByRole('button', { name: 'Save' }));
  return body;
}

export const NothingToSaveYet: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('textbox', { name: 'Skill body' })).toHaveValue('# Old');
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeDisabled();
  },
};

/** Only what changed is sent, with the version it was changed from. */
export const Saves: Story = {
  play: async ({ canvasElement }) => {
    const body = await editAndSave(canvasElement);
    await expect(await body.findByText('Skill saved')).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('UpdateSkill', {
      id: A_SKILL_ID,
      input: { description: 'New', baseVersion: 3 },
    });
  },
};

export const AsksWhenSomeoneElseSavedFirst: Story = {
  parameters: {
    api: {
      Skills: { skills: [] },
      UpdateSkill: apiError(HttpStatus.Conflict, 'changed', ApiErrorCode.StaleEdit),
      SkillById: { skill: skillRow({ description: 'Theirs', body: '# Old', tags: [], version: 5 }) },
    },
  },
  play: async ({ canvasElement }) => {
    const body = await editAndSave(canvasElement);
    const diff = await body.findByRole('region', { name: 'Description: theirs against yours' });
    await expect(diff).toHaveTextContent('Removed: Theirs');
    await expect(diff).toHaveTextContent('Added: New');
    await userEvent.click(body.getByRole('button', { name: 'Keep mine' }));
    await expect(apiRequest).toHaveBeenLastCalledWith('SkillById', { id: A_SKILL_ID });
    await expect(apiRequest).toHaveBeenCalledWith('UpdateSkill', {
      id: A_SKILL_ID,
      input: { description: 'New', baseVersion: 5 },
    });
  },
};
