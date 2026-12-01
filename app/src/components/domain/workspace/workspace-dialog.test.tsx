import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceDialog } from './workspace-dialog';

const createMutateAsync = vi.fn(async () => ({}));
const updateMutateAsync = vi.fn(async () => ({}));

vi.mock('@/lib/queries', () => ({
  useSkills: () => ({
    data: [
      { id: 'deploy-id', name: 'deploy', description: 'Ship it' },
      { id: 'testing-id', name: 'testing', description: '' },
    ],
  }),
  useCreateWorkspace: () => ({ mutateAsync: createMutateAsync, isPending: false }),
  useLatestWorkspace: () => vi.fn(),
  useUpdateWorkspace: () => ({ mutateAsync: updateMutateAsync, isPending: false }),
}));

vi.mock('@/lib/toast', async () => (await import('@/test/toasts')).mockToasts());

describe('WorkspaceDialog', () => {
  beforeEach(() => {
    createMutateAsync.mockClear();
    updateMutateAsync.mockClear();
  });

  it('requires a name before creating', async () => {
    render(<WorkspaceDialog open onOpenChange={() => {}} />);

    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('Give the workspace a name.')).toBeInTheDocument();
    expect(createMutateAsync).not.toHaveBeenCalled();
  });

  it('creates with the chosen members and no tool-mode override', async () => {
    const onOpenChange = vi.fn();
    render(<WorkspaceDialog open onOpenChange={onOpenChange} />);

    await userEvent.type(screen.getByLabelText(/^Name/), 'Backend');
    await userEvent.click(screen.getByRole('combobox', { name: /Skills/ }));
    await userEvent.click(await screen.findByRole('option', { name: 'deploy' }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(createMutateAsync).toHaveBeenCalledWith({
      name: 'Backend',
      description: '',
      enabled: true,
      skillIds: ['deploy-id'],
      skillToolMode: undefined,
    });
  });

  it('sends only what an edit changed, and the version it was based on', async () => {
    const onOpenChange = vi.fn();
    render(
      <WorkspaceDialog
        open
        onOpenChange={onOpenChange}
        workspace={
          {
            slug: 'backend',
            name: 'Backend',
            description: 'Services',
            enabled: false,
            skills: [{ id: 'testing-id', name: 'testing' }],
            skillToolMode: 'loader',
            version: 3,
            path: '/mcp/w/backend',
          } as never
        }
      />,
    );

    await userEvent.type(screen.getByLabelText('Description'), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(updateMutateAsync).toHaveBeenCalledWith({
      workspace: expect.objectContaining({ slug: 'backend', version: 3 }),
      changes: { description: 'Services!' },
    });
  });
});
