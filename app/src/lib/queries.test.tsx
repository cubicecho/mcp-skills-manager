import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aSkill } from '@/test/fixtures';
import * as api from './api';
import { ApiRequestError } from './graphql-client';
import {
  useDeleteSkillFile,
  useMoveSkillPath,
  useOpenSkill,
  useSkillFileContent,
  useSkills,
  useUpdateSkill,
  useUploadSkillFiles,
} from './queries';

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSkill: vi.fn(),
  getSkillNamed: vi.fn(),
  listSkills: vi.fn(),
  readSkillFile: vi.fn(),
  moveSkillPath: vi.fn(),
  deleteSkillPath: vi.fn(),
  updateSkill: vi.fn(),
  uploadSkillFile: vi.fn(),
}));

const NOTES = { path: 'notes.md', type: 'file', size: 5 } as const;
const GUIDE = { path: 'guide.md', type: 'file', size: 5 } as const;
const DEMO = aSkill({ name: 'demo', files: [NOTES, GUIDE] });
const { id } = DEMO;
const GONE = new ApiRequestError(404, 'That skill has been deleted');

/** Renders hooks in a fresh cache. */
function renderQueries<Result, Props>(hook: (props: Props) => Result, initialProps: Props) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, ...renderHook(hook, { wrapper, initialProps }) };
}

beforeEach(() => {
  vi.mocked(api.getSkill).mockReset().mockResolvedValue(DEMO);
  vi.mocked(api.getSkillNamed).mockReset().mockResolvedValue(DEMO);
  vi.mocked(api.listSkills).mockReset().mockResolvedValue([DEMO]);
  vi.mocked(api.readSkillFile)
    .mockReset()
    .mockImplementation(async (_id, path) => ({
      path,
      content: '',
      encoding: 'utf8',
      size: 0,
      binary: false,
      version: 1,
    }));
  vi.mocked(api.uploadSkillFile).mockReset();
});

describe('a skill whose files changed', () => {
  /** Opens a skill's list, two of its files and the skill itself, then forgets that they were fetched. */
  async function openAll<Mutation>(useMutation: () => Mutation) {
    const rendered = renderQueries(
      () => ({
        open: useOpenSkill('demo'),
        list: useSkills(),
        notes: useSkillFileContent(id, NOTES.path),
        guide: useSkillFileContent(id, GUIDE.path),
        mutation: useMutation(),
      }),
      {},
    );
    await waitFor(() => {
      const { open, list, notes, guide } = rendered.result.current;
      expect([open.skill !== undefined, list.isSuccess, notes.isSuccess, guide.isSuccess]).toEqual(Array(4).fill(true));
    });
    vi.mocked(api.readSkillFile).mockClear();
    vi.mocked(api.listSkills).mockClear();
    return rendered;
  }

  it('refetches the list and the files still there, not the file that was moved, nor the skill just returned', async () => {
    const { result } = await openAll(() => useMoveSkillPath(id));
    const moved = aSkill({ ...DEMO, files: [{ ...NOTES, path: 'moved.md' }, GUIDE] });
    vi.mocked(api.moveSkillPath).mockResolvedValue(moved);
    await act(() => result.current.mutation.mutateAsync({ from: 'notes.md', to: 'moved.md', baseVersion: 1 }));
    await waitFor(() => expect(api.readSkillFile).toHaveBeenCalledWith(id, 'guide.md'));
    expect(api.readSkillFile).not.toHaveBeenCalledWith(id, 'notes.md');
    expect(api.listSkills).toHaveBeenCalled();
    expect(api.getSkill).not.toHaveBeenCalled();
    expect(result.current.open.skill?.files).toEqual(moved.files);
  });

  it('does not refetch the file that was deleted', async () => {
    const { result } = await openAll(() => useDeleteSkillFile(id));
    vi.mocked(api.deleteSkillPath).mockResolvedValue(aSkill({ ...DEMO, files: [GUIDE] }));
    await act(() => result.current.mutation.mutateAsync({ path: 'notes.md', baseVersion: 1 }));
    await waitFor(() => expect(api.readSkillFile).toHaveBeenCalledWith(id, 'guide.md'));
    expect(api.readSkillFile).not.toHaveBeenCalledWith(id, 'notes.md');
    expect(api.deleteSkillPath).toHaveBeenCalledWith(id, { path: 'notes.md', baseVersion: 1 });
  });

  it('sends the version a change is based on', async () => {
    const { result } = await openAll(() => useUpdateSkill(id));
    vi.mocked(api.updateSkill).mockResolvedValue(aSkill({ ...DEMO, description: 'New' }));
    await act(() => result.current.mutation.mutateAsync({ description: 'New', baseVersion: 3 }));
    expect(api.updateSkill).toHaveBeenCalledWith({ id, version: 3 }, { description: 'New' });
  });
});

describe('useOpenSkill', () => {
  it('finds the skill by name once, and reads it by id from then on', async () => {
    const { result, queryClient } = renderQueries<ReturnType<typeof useOpenSkill>, string>(useOpenSkill, 'demo');
    await waitFor(() => expect(result.current.skill).toEqual(DEMO));
    expect(api.getSkill).not.toHaveBeenCalled();
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(api.getSkill).toHaveBeenCalledWith(id));
    expect(api.getSkillNamed).toHaveBeenCalledTimes(1);
  });

  it('keeps hold of a skill that is renamed, before and after the URL follows', async () => {
    const { result, queryClient, rerender } = renderQueries<ReturnType<typeof useOpenSkill>, string>(
      useOpenSkill,
      'demo',
    );
    await waitFor(() => expect(result.current.skill).toEqual(DEMO));
    vi.mocked(api.getSkill).mockResolvedValue(aSkill({ ...DEMO, name: 'renamed' }));
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(result.current.skill?.name).toBe('renamed'));
    rerender('renamed');
    expect(result.current.skill?.name).toBe('renamed');
    expect(api.getSkillNamed).toHaveBeenCalledTimes(1);
    // The old name is another skill's now.
    const other = aSkill({ id: '01980000-0000-7000-8000-000000000001', name: 'demo' });
    vi.mocked(api.getSkillNamed).mockResolvedValue(other);
    rerender('demo');
    await waitFor(() => expect(result.current.skill).toEqual(other));
  });

  it('keeps a deleted skill on screen, and finds the one that has its name only when asked to', async () => {
    const { result, queryClient } = renderQueries<ReturnType<typeof useOpenSkill>, string>(useOpenSkill, 'demo');
    await waitFor(() => expect(result.current.skill).toEqual(DEMO));
    vi.mocked(api.getSkill).mockRejectedValue(GONE);
    const later = aSkill({ id: '01980000-0000-7000-8000-000000000001', name: 'demo', body: 'later' });
    vi.mocked(api.getSkillNamed).mockResolvedValue(later);
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(result.current.error).toBe(GONE));
    expect(result.current.skill).toEqual(DEMO);
    act(() => result.current.reopen());
    await waitFor(() => expect(result.current.skill).toEqual(later));
  });

  it('says when no skill has the name, and finds one made later', async () => {
    vi.mocked(api.getSkillNamed).mockRejectedValueOnce(GONE);
    const { result, queryClient } = renderQueries<ReturnType<typeof useOpenSkill>, string>(useOpenSkill, 'demo');
    await waitFor(() => expect(result.current.error).toBe(GONE));
    expect(result.current.skill).toBeUndefined();
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(result.current.skill).toEqual(DEMO));
  });
});

describe('useUploadSkillFiles', () => {
  const upload = { id, version: 4 };
  const files = ['a.md', 'b.md', 'c.md'].map((path) => ({ path, content: '', encoding: 'utf8' as const }));

  it('bases each file on the save before it', async () => {
    let version = 4;
    vi.mocked(api.uploadSkillFile).mockImplementation(async (base) => ({ ...base, version: ++version }));
    const { result } = renderQueries(useUploadSkillFiles, {});
    await act(() => result.current.mutateAsync({ skill: upload, files }));
    expect(vi.mocked(api.uploadSkillFile).mock.calls.map(([base]) => base.version)).toEqual([4, 5, 6]);
  });

  it('stays on the version it knows once someone else has saved in between, so their file is not replaced', async () => {
    const versions = [5, 8, 9];
    vi.mocked(api.uploadSkillFile).mockImplementation(async (base) => ({ ...base, version: versions.shift() ?? 0 }));
    const { result } = renderQueries(useUploadSkillFiles, {});
    await act(() => result.current.mutateAsync({ skill: upload, files }));
    expect(vi.mocked(api.uploadSkillFile).mock.calls.map(([base]) => base.version)).toEqual([4, 5, 5]);
  });

  it('stops at the first file that is refused', async () => {
    vi.mocked(api.uploadSkillFile).mockRejectedValue(new ApiRequestError(409, 'stale', undefined, 'stale_edit'));
    const { result } = renderQueries(useUploadSkillFiles, {});
    await act(() => expect(result.current.mutateAsync({ skill: upload, files })).rejects.toThrow('stale'));
    expect(api.uploadSkillFile).toHaveBeenCalledTimes(1);
  });
});
