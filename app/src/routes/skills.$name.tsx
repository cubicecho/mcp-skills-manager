import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect } from 'react';
import { ConfirmButton } from '@/components/confirm-button';
import { SkillWorkspace } from '@/components/domain/skill/editor/skill-workspace';
import { LoadError } from '@/components/load-state';
import { Alert } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { isNotFound } from '@/lib/api';
import { useOpenSkill } from '@/lib/queries';

/** `edit` opens `file` in the editor, once: the page drops it as soon as the editor is open. */
type SkillSearch = { file?: string; edit?: boolean };

/**
 * One skill's files. The selected file (relative to the skill root; absent, the skill's own Markdown)
 * lives in the URL, so a preview can be linked to, reloaded, and walked back through.
 */
export const Route = createFileRoute('/skills/$name')({
  validateSearch: (search: Record<string, unknown>): SkillSearch => {
    // biome-ignore lint/plugin: the value is unknown, and only true itself counts.
    const isEditing = search.edit === true || search.edit === 'true';
    return {
      ...(typeof search.file === 'string' && search.file ? { file: search.file } : {}),
      ...(isEditing ? { edit: true } : {}),
    };
  },
  component: SkillPage,
});

/** The editor for the skill named in the URL, or a skeleton or an error while it cannot be shown. */
function SkillPage() {
  const { name } = Route.useParams();
  const { file, edit } = Route.useSearch();
  // biome-ignore lint/plugin: useSearch keeps values validateSearch left out, and only true itself counts.
  const isEditRequested = edit === true;
  const navigate = useNavigate();
  const { skill, error, reopen } = useOpenSkill(name);

  const select = useCallback(
    (path: string | undefined, options?: { edit?: boolean }) =>
      void navigate({
        to: '/skills/$name',
        params: { name },
        search: { ...(path ? { file: path } : {}), ...(options?.edit ? { edit: true } : {}) },
      }),
    [navigate, name],
  );

  const dropEdit = useCallback(
    () =>
      void navigate({
        to: '/skills/$name',
        params: { name },
        search: ({ edit: _, ...rest }) => rest,
        replace: true,
      }),
    [navigate, name],
  );

  // A rename, made here or by someone else, moves the URL. It is the same page, so unsaved edits are not asked about.
  const currentName = skill?.name ?? name;
  useEffect(() => {
    if (currentName !== name) {
      void navigate({
        to: '/skills/$name',
        params: { name: currentName },
        search: (search) => search,
        replace: true,
        ignoreBlocker: true,
      });
    }
  }, [navigate, name, currentName]);

  if (skill === undefined) {
    return error === null ? (
      <div className="h-full p-6">
        <Skeleton role="status" aria-label="Loading the skill" className="h-full min-h-60 w-full" />
      </div>
    ) : (
      <div className="p-6">
        <LoadError error={error} onRetry={reopen} what="this skill" />
      </div>
    );
  }
  // What was read before stays on screen when it cannot be read again: there may be unsaved edits to it.
  return (
    <div className="md:flex md:h-full md:min-h-0 md:flex-col">
      {isNotFound(error) && (
        // Kept in view: on a phone the editor scrolls with the page.
        <div className="sticky top-0 z-10 shrink-0 bg-background p-4 md:static">
          <Alert
            variant="warning"
            title="Someone else deleted this skill"
            description="It cannot be saved any more. Copy what you want to keep."
            actionSlot={
              <ConfirmButton
                variant="outline"
                content="Look again"
                title="Leave the deleted skill?"
                description={`Opens the skill named "${skill.name}" now, if there is one. Edits that were not saved are lost.`}
                confirmLabel="Leave it"
                onConfirm={reopen}
              />
            }
          />
        </div>
      )}
      <div className="md:min-h-0 md:flex-1">
        <SkillWorkspace
          key={skill.id}
          skill={skill}
          selected={file}
          startEditing={isEditRequested}
          onSelect={select}
          onEditStarted={dropEdit}
        />
      </div>
    </div>
  );
}
