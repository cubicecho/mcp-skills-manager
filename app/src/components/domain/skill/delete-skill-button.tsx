import { DeleteButton } from '@/components/domain/delete-button';
import type { SkillSummary } from '@/lib/api';
import { useDeleteSkill } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/**
 * Deletes a skill, the version the reader sees, once they have confirmed it.
 *
 * @param props - The skill, and what to do once it is gone.
 * @returns The button, named "Delete <name>".
 */
export function DeleteSkillButton({
  skill,
  onDeleted,
}: {
  /** The skill to delete, at the version shown. */
  skill: Pick<SkillSummary, 'id' | 'name' | 'version'>;
  /** Called once the server has deleted it. A refusal is toasted instead. */
  onDeleted?: () => void;
}) {
  const toast = useToasts();
  const remove = useDeleteSkill();
  return (
    <DeleteButton
      name={skill.name}
      title={`Delete skill "${skill.name}"?`}
      description={`This permanently deletes "${skill.name}", its supporting files and its history. Workspaces that list it drop it.`}
      onConfirm={() => remove.mutate(skill, { onSuccess: onDeleted, onError: toast.apiError })}
    />
  );
}
