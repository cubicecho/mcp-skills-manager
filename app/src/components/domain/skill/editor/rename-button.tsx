import { slugSchema } from '@mcp-skills/shared';
import { useState } from 'react';
import { PathPromptDialog } from '@/components/domain/skill/path-prompt-dialog';
import { Button } from '@/components/ui/button';
import { Pencil } from '@/components/ui/icons';
import type { SkillDetail } from '@/lib/api';
import { useUpdateSkill } from '@/lib/queries';
import { reported } from '@/lib/reported';
import { useToasts } from '@/lib/toast';

/** The button that renames a skill through a prompt dialog. */
export function RenameButton({
  skill,
}: {
  /** The skill to rename. */
  skill: SkillDetail;
}) {
  const toast = useToasts();
  const update = useUpdateSkill(skill.id);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Rename skill"
        onClick={() => setOpen(true)}
        iconSlot={<Pencil />}
      />
      {open && (
        <PathPromptDialog
          onClose={() => setOpen(false)}
          prompt={{
            title: 'Rename skill',
            description: 'Clients load the skill by its id, and an export names its file or folder after it.',
            label: 'Skill id',
            initial: skill.name,
            submitLabel: 'Rename',
            validate: (value) =>
              slugSchema.safeParse(value).success
                ? undefined
                : 'Must be a lowercase slug (letters, digits, dots, dashes, underscores).',
            onSubmit: async (next) => {
              const result = await reported(
                update.mutateAsync({ name: next, baseVersion: skill.version }),
                toast.apiError,
              );
              toast.success(`Renamed to ${result.name}`);
            },
          }}
        />
      )}
    </>
  );
}
