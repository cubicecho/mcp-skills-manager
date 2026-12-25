import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { appRoutes, OTHER_SKILL_ID, skillRow } from '@/storybook/fixtures';
import { apiError, apiRequest, emitChange, pending } from '@/storybook/mock-api';
import { A_SKILL_ID } from '@/test/fixtures';

/** What the server says of the open skill, once a story has changed it. */
let later: unknown;

const GONE = apiError(HttpStatus.NotFound, 'That skill has been deleted');

const meta = {
  title: 'routes/skill',
  beforeEach: () => {
    later = undefined;
  },
  parameters: {
    route: '/skills/commit-messages',
    api: appRoutes({ SkillById: () => later ?? { skill: skillRow() } }),
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens the editor and types into it. */
async function editBody(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByRole('button', { name: 'Edit' }));
  const box = await canvas.findByRole('textbox', { name: 'Skill body' });
  await userEvent.clear(box);
  await userEvent.type(box, 'Precious');
  return canvas;
}

export const OpensTheSkill: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Commit messages' })).toBeVisible();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

/** The open file is in the URL, so it can be linked to and reloaded. */
export const OpensTheFileInTheUrl: Story = {
  parameters: { route: '/skills/commit-messages?file=docs%2Fnotes.md' },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('heading', { name: 'Notes' })).toBeVisible();
    await expect(apiRequest).toHaveBeenCalledWith('SkillFileContent', { id: A_SKILL_ID, path: 'docs/notes.md' });
  },
};

/** An address made by the app says `edit=true`; it opens the editor and is then dropped from the URL. */
export const OpensTheEditorFromTheUrl: Story = {
  parameters: { route: '/skills/commit-messages?edit=true' },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('textbox', { name: 'Skill body' })).toBeVisible();
  },
};

/** Any other value of `edit` opens the preview. */
export const IgnoresAnUnknownEditValue: Story = {
  parameters: { route: '/skills/commit-messages?edit=no' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: 'Edit' })).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'Skill body' })).toBeNull();
  },
};

/** A skill is followed by id: renamed by someone else, it stays open with what was typed. */
export const KeepsUnsavedEditsThroughARename: Story = {
  play: async ({ canvasElement }) => {
    const canvas = await editBody(canvasElement);
    later = { skill: skillRow({ name: 'renamed' }) };
    await waitFor(() => {
      emitChange({ skills: true });
      expect(canvas.getByText('skills/renamed/SKILL.md')).toBeVisible();
    });
    await expect(canvas.getByRole('textbox', { name: 'Skill body' })).toHaveValue('Precious');
    await expect(apiRequest).not.toHaveBeenCalledWith('SkillByName', { name: 'renamed' });
  },
};

/** Deleted by someone else, what was typed stays to be copied; the skill that has its name now is another. */
export const KeepsUnsavedEditsOfADeletedSkill: Story = {
  parameters: {
    api: appRoutes({
      SkillById: ({ id }: { id: string }) =>
        id === A_SKILL_ID ? (later ?? { skill: skillRow() }) : { skill: skillRow({ id }) },
      SkillByName: () => ({
        skill: later === undefined ? skillRow() : skillRow({ id: OTHER_SKILL_ID, body: '# Later' }),
      }),
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = await editBody(canvasElement);
    later = GONE;
    await waitFor(() => {
      emitChange({ skills: true });
      expect(canvas.getByText('Someone else deleted this skill')).toBeVisible();
    });
    await expect(canvas.getByRole('textbox', { name: 'Skill body' })).toHaveValue('Precious');
    await userEvent.click(canvas.getByRole('button', { name: 'Look again' }));
    await userEvent.click(await within(canvasElement.ownerDocument.body).findByRole('button', { name: 'Leave it' }));
    await expect(await canvas.findByRole('heading', { name: 'Later' })).toBeVisible();
  },
};

/** Deleted here, the skill is left for the list without asking about unsaved edits or saying someone else deleted it. */
export const LeavesTheSkillItDeleted: Story = {
  parameters: {
    api: appRoutes({
      SkillById: () => later ?? { skill: skillRow() },
      DeleteSkill: () => {
        later = GONE;
        return { deleteSkill: A_SKILL_ID };
      },
    }),
  },
  play: async ({ canvasElement }) => {
    await editBody(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(body.getByRole('button', { name: 'Delete commit-messages' }));
    apiRequest.mockClear();
    await userEvent.click(await body.findByRole('button', { name: 'Delete' }));
    await expect(await body.findByRole('searchbox', { name: 'Search skills' })).toBeVisible();
    await expect(body.getByText('Deleted commit-messages')).toBeVisible();
    await expect(body.queryByText('Someone else deleted this skill')).toBeNull();
    await expect(body.queryByRole('alertdialog')).toBeNull();
    await expect(apiRequest).not.toHaveBeenCalledWith('SkillById', { id: A_SKILL_ID });
  },
};

/** A refresh that fails leaves what was read before, and what was typed, on screen. */
export const KeepsUnsavedEditsThroughAFailedRefresh: Story = {
  play: async ({ canvasElement }) => {
    const canvas = await editBody(canvasElement);
    later = apiError(HttpStatus.InternalServerError, 'Unexpected error.');
    apiRequest.mockClear();
    await waitFor(() => {
      emitChange({ skills: true });
      expect(apiRequest).toHaveBeenCalledWith('SkillById', { id: A_SKILL_ID });
    });
    await expect(canvas.getByRole('textbox', { name: 'Skill body' })).toHaveValue('Precious');
    await expect(canvas.queryByText('Unexpected error.')).toBeNull();
  },
};

export const Loading: Story = {
  parameters: { api: appRoutes({ SkillByName: pending() }) },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('status', { name: 'Loading the skill' })).toBeVisible();
  },
};

export const Unknown: Story = {
  parameters: { route: '/skills/nowhere' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Unknown skill "nowhere"')).toBeVisible();
    await expect(canvas.queryByText('Someone else deleted this skill')).toBeNull();
  },
};
