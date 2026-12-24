import { ApiErrorCode, SKILL_NAME_RULE } from '@mcp-skills/shared';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/graphql-client';
import { A_SKILL_ID, aSkill } from '@/test/fixtures';
import { toasts } from '@/test/toasts';
import { UPLOAD_SKILL_FORM_ID, UploadSkillForm } from './upload-skill-form';

const mutate = vi.fn();
const navigate = vi.fn();

const findSkill = vi.fn();

vi.mock('@/lib/queries', () => ({
  useImportSkill: () => ({ mutate, isPending: false }),
  useFindSkill: () => findSkill,
}));
vi.mock('@/lib/toast', async () => (await import('@/test/toasts')).mockToasts());
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
// jsdom's `File` cannot be read as bytes, so the picker is a button that hands over one Markdown file.
vi.mock('@/components/ui/file-picker', () => ({
  FilePickerButton: ({ label, onPickMany }: { label: string; onPickMany: (files: unknown[]) => void }) => (
    <button
      type="button"
      onClick={() =>
        onPickMany([{ name: PICKED_NAME, path: PICKED_NAME, type: 'text/markdown', text: '', bytes: PICKED_BYTES }])
      }
    >
      {label}
    </button>
  ),
}));

const PICKED_NAME = 'My Skill.md';
const PICKED_BYTES = new TextEncoder().encode('# Hello\n');

/** The form with the submit button its dialog would draw in the footer. */
function renderForm(onStatusChange = vi.fn(), onImported = vi.fn()) {
  render(
    <>
      <UploadSkillForm onStatusChange={onStatusChange} onImported={onImported} />
      <button type="submit" form={UPLOAD_SKILL_FORM_ID}>
        Import skill
      </button>
    </>,
  );
  return { onStatusChange, onImported };
}

/** Pick the Markdown file through the file picker. */
async function pickMarkdown() {
  await userEvent.click(screen.getByRole('button', { name: 'Choose .md or .zip' }));
}

describe('UploadSkillForm', () => {
  beforeEach(() => {
    mutate.mockReset();
    navigate.mockReset();
    findSkill.mockReset().mockResolvedValue(aSkill({ name: 'my-skill', version: 3 }));
  });

  it('names the skill after the picked file and imports it', async () => {
    const { onStatusChange, onImported } = renderForm();
    mutate.mockImplementation((_body, options) => options.onSuccess({ name: 'my-skill' }));

    await pickMarkdown();

    expect(await screen.findByLabelText(/^Skill id/)).toHaveValue('my-skill');
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith({ ready: true, pending: false, dirty: true }));

    await userEvent.click(screen.getByRole('button', { name: 'Import skill' }));

    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(mutate.mock.calls[0]?.[0]).toMatchObject({ name: 'my-skill', format: 'file' });
    expect(onImported).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith({ to: '/skills/$name', params: { name: 'my-skill' } });
  });

  it('refuses an id that is not a slug', async () => {
    const { onStatusChange } = renderForm();

    await pickMarkdown();
    await userEvent.type(await screen.findByLabelText(/^Skill id/), ' Nope');
    await userEvent.click(screen.getByRole('button', { name: 'Import skill' }));

    expect(screen.getByText(`Must be ${SKILL_NAME_RULE}.`)).toBeInTheDocument();
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith({ ready: false, pending: false, dirty: true }));
    expect(mutate).not.toHaveBeenCalled();
  });

  it('is not dirty before anything is picked', () => {
    const { onStatusChange } = renderForm();

    expect(onStatusChange).toHaveBeenLastCalledWith({ ready: false, pending: false, dirty: false });
  });

  it('offers to replace a skill that has the name, and does so only when told to', async () => {
    const { onImported } = renderForm();
    mutate.mockImplementationOnce((_body, options) =>
      options.onError(new ApiRequestError(409, 'exists', undefined, ApiErrorCode.SkillExists)),
    );
    await pickMarkdown();
    await userEvent.click(screen.getByRole('button', { name: 'Import skill' }));

    expect(await screen.findByText('There is already a skill named "my-skill"')).toBeInTheDocument();
    expect(mutate.mock.calls[0]?.[0].replace).toBeUndefined();
    expect(onImported).not.toHaveBeenCalled();

    mutate.mockImplementation((_body, options) => options.onSuccess({ name: 'my-skill' }));
    await userEvent.click(screen.getByRole('button', { name: 'Replace it' }));
    expect(mutate.mock.calls[1]?.[0]).toMatchObject({
      name: 'my-skill',
      replace: true,
      skillId: A_SKILL_ID,
      baseVersion: 3,
    });
    expect(onImported).toHaveBeenCalled();
  });

  it('asks again about a skill someone has changed since the offer, and drops the offer when it is gone', async () => {
    const refuse = (code: ApiErrorCode) => (_body: unknown, options: { onError: (error: unknown) => void }) =>
      options.onError(new ApiRequestError(409, 'no', undefined, code));
    renderForm();
    mutate.mockImplementationOnce(refuse(ApiErrorCode.SkillExists));
    await pickMarkdown();
    await userEvent.click(screen.getByRole('button', { name: 'Import skill' }));
    const replace = await screen.findByRole('button', { name: 'Replace it' });

    mutate.mockImplementationOnce(refuse(ApiErrorCode.StaleEdit));
    findSkill.mockResolvedValueOnce(aSkill({ name: 'my-skill', version: 4 }));
    await userEvent.click(replace);
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining('changed that skill')));

    mutate.mockImplementationOnce(refuse(ApiErrorCode.StaleEdit));
    findSkill.mockRejectedValueOnce(new ApiRequestError(404, 'gone'));
    await userEvent.click(replace);
    expect(mutate.mock.calls[2]?.[0]).toMatchObject({ baseVersion: 4 });
    await waitFor(() => expect(replace).not.toBeInTheDocument());
  });

  it('takes the offer back once another name is typed', async () => {
    renderForm();
    mutate.mockImplementationOnce((_body, options) =>
      options.onError(new ApiRequestError(409, 'exists', undefined, ApiErrorCode.SkillExists)),
    );
    await pickMarkdown();
    await userEvent.click(screen.getByRole('button', { name: 'Import skill' }));
    await screen.findByRole('button', { name: 'Replace it' });
    await userEvent.type(screen.getByLabelText(/^Skill id/), '-2');
    expect(screen.queryByRole('button', { name: 'Replace it' })).not.toBeInTheDocument();
  });
});
