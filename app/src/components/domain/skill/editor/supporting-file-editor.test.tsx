import { ApiErrorCode } from '@mcp-skills/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, type Ref } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api';
import { toasts } from '@/test/toasts';
import type { EditorHandle } from './editor-frame';
import { SupportingFileEditor } from './supporting-file-editor';

type MutateOptions = { onSuccess?: (skill: { version: number }) => void; onError?: (error: unknown) => void };
const mutate = vi.fn((_input: unknown, options?: MutateOptions) => options?.onSuccess?.({ version: 2 }));
const refetch = vi.fn();
const fetchSkill = vi.fn();
const onGone = vi.fn();
let fileQuery: {
  data?: { content: string; binary: boolean; size: number; version: number };
  isPending: boolean;
  error: null;
};

vi.mock('@/lib/queries', () => ({
  useSkillFileContent: () => ({ ...fileQuery, refetch }),
  useFetchSkill: () => fetchSkill,
  useWriteSkillFile: () => ({ mutate, isPending: false }),
}));

vi.mock('@/lib/toast', async () => (await import('@/test/toasts')).mockToasts());

const PATH = 'reference/notes.md';
// The card is labelled by the path too, so the textarea is found by its role.
const editor = () => screen.getByRole('textbox', { name: PATH });
const saveButton = () => screen.getByRole('button', { name: /Save/ });
const pressSaveChord = () => fireEvent.keyDown(document.body, { key: 's', ctrlKey: true });

function renderEditor(handle?: Ref<EditorHandle>) {
  return render(
    <SupportingFileEditor skillName="pdf-forms" path={PATH} ref={handle} onClose={() => {}} onGone={onGone} />,
  );
}

describe('SupportingFileEditor', () => {
  beforeEach(() => {
    mutate.mockClear();
    onGone.mockClear();
    toasts.success.mockClear();
    fileQuery = { data: { content: '# Notes', binary: false, size: 7, version: 1 }, isPending: false, error: null };
  });

  it('starts clean, showing the file as saved', () => {
    const handle = createRef<EditorHandle>();
    renderEditor(handle);

    expect(editor()).toHaveValue('# Notes');
    expect(saveButton()).toBeDisabled();
    expect(handle.current?.hasUnsavedChanges()).toBe(false);
  });

  it('is dirty after an edit and clean again once the edit is undone', async () => {
    const handle = createRef<EditorHandle>();
    renderEditor(handle);

    await userEvent.type(editor(), '!');
    expect(handle.current?.hasUnsavedChanges()).toBe(true);
    expect(saveButton()).toBeEnabled();

    await userEvent.type(editor(), '{Backspace}');
    expect(handle.current?.hasUnsavedChanges()).toBe(false);
  });

  it('writes the file and is clean once the write succeeds', async () => {
    const handle = createRef<EditorHandle>();
    renderEditor(handle);

    await userEvent.type(editor(), '!');
    await userEvent.click(saveButton());

    expect(mutate.mock.calls[0]?.[0]).toEqual({ path: PATH, content: '# Notes!', encoding: 'utf8', baseVersion: 1 });
    expect(toasts.success).toHaveBeenCalledWith(`Saved ${PATH}`);
    expect(handle.current?.hasUnsavedChanges()).toBe(false);
    expect(saveButton()).toBeDisabled();
    expect(editor()).toHaveValue('# Notes!');
  });

  it('keeps what is typed while the saved file is still being read back', async () => {
    const view = renderEditor();

    await userEvent.type(editor(), '!');
    await userEvent.click(saveButton());
    await userEvent.type(editor(), '?');

    // The refetch a save sets off lands, carrying the text as saved.
    fileQuery = { data: { content: '# Notes!', binary: false, size: 8, version: 2 }, isPending: false, error: null };
    view.rerender(<SupportingFileEditor skillName="pdf-forms" path={PATH} onClose={() => {}} onGone={onGone} />);

    expect(editor()).toHaveValue('# Notes!?');
    expect(saveButton()).toBeEnabled();
  });

  it('takes a changed file as read when nothing is unsaved', () => {
    const view = renderEditor();

    fileQuery = {
      data: { content: '# Rewritten', binary: false, size: 11, version: 1 },
      isPending: false,
      error: null,
    };
    view.rerender(<SupportingFileEditor skillName="pdf-forms" path={PATH} onClose={() => {}} onGone={onGone} />);

    expect(editor()).toHaveValue('# Rewritten');
    expect(saveButton()).toBeDisabled();
  });

  it('saves on Ctrl+S only when there is something to save', async () => {
    renderEditor();

    pressSaveChord();
    expect(mutate).not.toHaveBeenCalled();

    await userEvent.type(editor(), '!');
    pressSaveChord();
    // The form submits on the next tick.
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
  });

  it('offers no editor for a binary file', () => {
    fileQuery = { data: { content: '', binary: true, size: 2048, version: 1 }, isPending: false, error: null };
    renderEditor();

    expect(screen.getByText(/This file is binary/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: PATH })).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('offers no editor while the file loads', () => {
    fileQuery = { isPending: true, error: null };
    renderEditor();

    expect(screen.queryByRole('textbox', { name: PATH })).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('keeps unsaved edits to the version they were made to when someone else’s text arrives', async () => {
    const view = renderEditor();
    await userEvent.type(editor(), '!');
    fileQuery = {
      data: { content: '# Theirs', binary: false, size: 8, version: 4 },
      isPending: false,
      error: null,
    };
    view.rerender(<SupportingFileEditor skillName="pdf-forms" path={PATH} onClose={() => {}} onGone={onGone} />);
    expect(editor()).toHaveValue('# Notes!');
    await userEvent.click(saveButton());
    expect(mutate.mock.calls[0]?.[0]).toMatchObject({ content: '# Notes!', baseVersion: 1 });
  });

  describe('when someone else has saved meanwhile', () => {
    beforeEach(async () => {
      refetch.mockResolvedValue({ data: { content: '# Theirs', binary: false, size: 8, version: 4 }, error: null });
      mutate.mockImplementationOnce((_input, options) =>
        options?.onError?.(new ApiRequestError(409, 'changed', undefined, ApiErrorCode.StaleEdit)),
      );
      renderEditor();
      await userEvent.type(editor(), '!');
      await userEvent.click(saveButton());
      await screen.findByRole('dialog', { name: 'Someone else changed this' });
    });

    it('keeps mine by writing it over theirs, from their version', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
      expect(mutate.mock.calls[1]?.[0]).toMatchObject({ content: '# Notes!', baseVersion: 4 });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('takes theirs, writing nothing', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Take theirs' }));
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(editor()).toHaveValue('# Theirs');
      expect(saveButton()).toBeDisabled();
    });
  });

  describe('when someone else has deleted the file meanwhile', () => {
    const handle = createRef<EditorHandle>();

    beforeEach(async () => {
      refetch.mockResolvedValue({ data: undefined, error: new ApiRequestError(404, 'No file') });
      fetchSkill.mockResolvedValue({ version: 6 });
      mutate.mockImplementationOnce((_input, options) =>
        options?.onError?.(new ApiRequestError(409, 'changed', undefined, ApiErrorCode.StaleEdit)),
      );
      renderEditor(handle);
      await userEvent.type(editor(), '!');
      await userEvent.click(saveButton());
      await screen.findByRole('dialog', { name: 'Someone else deleted this' });
    });

    it('keeps mine by creating it again, from the version it is gone at', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
      expect(mutate.mock.calls[1]?.[0]).toMatchObject({ content: '# Notes!', baseVersion: 6 });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(onGone).not.toHaveBeenCalled();
    });

    it('takes theirs by dropping the edits and leaving the file', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Take theirs' }));
      await waitFor(() => expect(onGone).toHaveBeenCalled());
      expect(handle.current?.hasUnsavedChanges()).toBe(false);
      expect(mutate).toHaveBeenCalledTimes(1);
    });
  });
});
