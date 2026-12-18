import { ApiErrorCode } from '@mcp-skills/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SkillDetail } from '@/lib/api';
import { ApiRequestError } from '@/lib/graphql-client';
import { aSkill } from '@/test/fixtures';
import { toasts } from '@/test/toasts';
import type { EditorHandle } from './editor-frame';
import { SkillBodyEditor } from './skill-body-editor';

type MutateOptions = { onSuccess?: (skill: SkillDetail) => void; onError?: (error: unknown) => void };
/** Answers a save as the server does: the skill with what was sent, at the next version. */
const mutate = vi.fn((input: Partial<SkillDetail>, options?: MutateOptions) =>
  options?.onSuccess?.({ ...SKILL, ...input, version: SKILL.version + 1 }),
);
const fetchSkill = vi.fn();

vi.mock('@/lib/queries', () => ({
  useSkills: () => ({ data: [{ name: 'other', tags: ['git', 'style'] }] }),
  useFetchSkill: () => fetchSkill,
  useUpdateSkill: () => ({ mutate, isPending: false }),
}));

vi.mock('@/lib/toast', async () => (await import('@/test/toasts')).mockToasts());

const SKILL = aSkill({ description: 'Write commits', body: '# Commits', tags: ['git'] });

const saveButton = () => screen.getByRole('button', { name: /Save/ });
const pressSaveChord = () => fireEvent.keyDown(document.body, { key: 's', ctrlKey: true });

describe('SkillBodyEditor', () => {
  beforeEach(() => {
    mutate.mockClear();
    fetchSkill.mockReset();
    toasts.success.mockClear();
  });

  it('starts clean, showing the skill as saved', () => {
    const handle = createRef<EditorHandle>();
    render(<SkillBodyEditor skill={SKILL} ref={handle} onClose={() => {}} />);

    expect(screen.getByLabelText(/^Description/)).toHaveValue('Write commits');
    expect(screen.getByLabelText('Skill body')).toHaveValue('# Commits');
    expect(saveButton()).toBeDisabled();
    expect(handle.current?.hasUnsavedChanges()).toBe(false);
  });

  it('is dirty after an edit and clean again once the edit is undone', async () => {
    const handle = createRef<EditorHandle>();
    render(<SkillBodyEditor skill={SKILL} ref={handle} onClose={() => {}} />);

    await userEvent.type(screen.getByLabelText('Skill body'), '!');
    expect(handle.current?.hasUnsavedChanges()).toBe(true);
    expect(saveButton()).toBeEnabled();

    await userEvent.type(screen.getByLabelText('Skill body'), '{Backspace}');
    expect(handle.current?.hasUnsavedChanges()).toBe(false);
    expect(saveButton()).toBeDisabled();
  });

  it('saves the description, body and tags together', async () => {
    render(<SkillBodyEditor skill={SKILL} onClose={() => {}} />);

    await userEvent.type(screen.getByLabelText(/^Description/), ' well');
    await userEvent.type(screen.getByLabelText('Skill body'), '!');
    await userEvent.click(screen.getByRole('combobox', { name: /Tags/ }));
    await userEvent.click(await screen.findByRole('option', { name: 'style' }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(saveButton());

    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      description: 'Write commits well',
      body: '# Commits!',
      tags: ['git', 'style'],
      baseVersion: 1,
    });
    expect(toasts.success).toHaveBeenCalledWith('Skill saved');
  });

  it('is clean once the saved skill comes back', async () => {
    const handle = createRef<EditorHandle>();
    const { rerender } = render(<SkillBodyEditor skill={SKILL} ref={handle} onClose={() => {}} />);

    await userEvent.type(screen.getByLabelText('Skill body'), '!');
    await userEvent.click(saveButton());
    rerender(<SkillBodyEditor skill={{ ...SKILL, body: '# Commits!', version: 2 }} ref={handle} onClose={() => {}} />);

    expect(handle.current?.hasUnsavedChanges()).toBe(false);
    expect(saveButton()).toBeDisabled();
  });

  it('saves on Ctrl+S only when there is something to save', async () => {
    render(<SkillBodyEditor skill={SKILL} onClose={() => {}} />);

    pressSaveChord();
    expect(mutate).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText('Skill body'), '!');
    pressSaveChord();
    // The form submits on the next tick.
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    expect(mutate.mock.calls[0]?.[0]).toMatchObject({ body: '# Commits!' });
  });

  it('hands Close to the caller, which owns the unsaved-changes question', async () => {
    const onClose = vi.fn();
    render(<SkillBodyEditor skill={SKILL} onClose={onClose} />);

    await userEvent.type(screen.getByLabelText('Skill body'), '!');
    await userEvent.click(screen.getByRole('button', { name: /Close/ }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mutate).not.toHaveBeenCalled();
  });

  it('sends only what was changed, so it leaves what someone else changed alone', async () => {
    render(<SkillBodyEditor skill={SKILL} onClose={() => {}} />);
    await userEvent.type(screen.getByLabelText(/^Description/), ' well');
    await userEvent.click(saveButton());
    expect(mutate.mock.calls[0]?.[0]).toEqual({ description: 'Write commits well', baseVersion: 1 });
  });

  it('follows a later version while nothing is unsaved, and keeps unsaved edits to the version they were made to', async () => {
    const { rerender } = render(<SkillBodyEditor skill={SKILL} onClose={() => {}} />);
    rerender(<SkillBodyEditor skill={{ ...SKILL, body: '# Theirs', version: 2 }} onClose={() => {}} />);
    expect(screen.getByLabelText('Skill body')).toHaveValue('# Theirs');
    expect(saveButton()).toBeDisabled();

    await userEvent.type(screen.getByLabelText('Skill body'), '!');
    rerender(<SkillBodyEditor skill={{ ...SKILL, body: '# Later', version: 3 }} onClose={() => {}} />);
    expect(screen.getByLabelText('Skill body')).toHaveValue('# Theirs!');
    await userEvent.click(saveButton());
    expect(mutate.mock.calls[0]?.[0]).toEqual({ body: '# Theirs!', baseVersion: 2 });
  });

  describe('when someone else has saved meanwhile', () => {
    const theirs = { ...SKILL, body: '# Theirs', version: 5 };
    const stale = new ApiRequestError(409, 'changed', undefined, ApiErrorCode.StaleEdit);

    beforeEach(async () => {
      fetchSkill.mockResolvedValue(theirs);
      mutate.mockImplementationOnce((_input, options) => options?.onError?.(stale));
      render(<SkillBodyEditor skill={SKILL} onClose={() => {}} />);
      await userEvent.type(screen.getByLabelText('Skill body'), '!');
      await userEvent.click(saveButton());
      await screen.findByRole('dialog', { name: 'Someone else changed this' });
    });

    it('compares the two, showing only what differs', () => {
      const diff = screen.getByRole('region', { name: 'Body: theirs against yours' });
      expect(diff).toHaveTextContent('Removed: # Theirs');
      expect(diff).toHaveTextContent('Added: # Commits!');
      expect(screen.queryByText('Description', { selector: '[role=dialog] span' })).not.toBeInTheDocument();
    });

    it('keeps mine by saving it over theirs, from their version', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
      expect(mutate.mock.calls[1]?.[0]).toEqual({ body: '# Commits!', baseVersion: 5 });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(saveButton()).toBeDisabled();
    });

    it('takes theirs, saving nothing', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Take theirs' }));
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText('Skill body')).toHaveValue('# Theirs');
      expect(saveButton()).toBeDisabled();
    });

    it('goes back to the edits, and asks again at the next save', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
      expect(screen.getByLabelText('Skill body')).toHaveValue('# Commits!');
      await userEvent.click(saveButton());
      expect(mutate.mock.calls[1]?.[0]).toEqual({ body: '# Commits!', baseVersion: 1 });
    });
  });
});
