import { useState } from 'react';
import { useAppForm } from '@/components/app-form';
import { DialogLayout } from '@/components/dialog-layout';
import { EMPTY_GIT_SOURCE, GitSourceFields, readGitSourceDraft } from '@/components/domain/skill/git-source-fields';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { FormElement } from '@/components/ui/form-element';
import { GitBranch } from '@/components/ui/icons';
import type { SkillBase, SkillDetail } from '@/lib/api';
import { useLinkSkillSource } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

const LINK_SOURCE_FORM_ID = 'link-source-form';

/** The button that links an existing skill to a folder in a git repo, replacing its content from it. */
export function LinkSourceButton({
  skill,
}: {
  /** The skill to link. */
  skill: SkillDetail;
}) {
  const toast = useToasts();
  const link = useLinkSkillSource();
  const [open, setOpen] = useState(false);
  // As it was when the dialog was opened: what is changed after that is not replaced unseen.
  const [base, setBase] = useState<SkillBase>(skill);
  const form = useAppForm({
    defaultValues: { source: EMPTY_GIT_SOURCE },
    onSubmit: async ({ value }) => {
      const { source } = readGitSourceDraft(value.source);
      if (!source) {
        return;
      }
      try {
        await link.mutateAsync({ skill: base, source });
        toast.success('Linked — content replaced from the repo');
        handleOpenChange(false);
      } catch (error) {
        toast.apiError(error);
      }
    },
  });

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      form.reset();
    }
    setOpen(next);
  };

  return (
    <form.AppForm>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Link to Git source"
        onClick={() => {
          setBase(skill);
          setOpen(true);
        }}
        iconSlot={<GitBranch />}
      />
      <DialogLayout
        open={open}
        onOpenChange={handleOpenChange}
        title="Link to Git source"
        description="Point this skill at a folder in a git repo and keep it in step by syncing."
        hasUnsavedChanges={() => form.state.isDefaultValue === false}
        contentSlot={
          <FormElement id={LINK_SOURCE_FORM_ID} className="gap-4 py-1" onSubmit={() => void form.handleSubmit()}>
            <Alert
              variant="warning"
              title={`The content of "${skill.name}" is replaced`}
              description="Its Markdown and every supporting file are swapped for the folder in the repo, and it can no longer be edited here or by agents while linked. Its id, workspaces and settings are kept. Export a .zip first to keep a copy."
            />
            <GitSourceFields form={form} autoFocus />
          </FormElement>
        }
        footerActionsSlot={(close) => (
          <>
            <Button type="button" variant="outline" onClick={close} content="Cancel" />
            <form.Subscribe selector={(state) => readGitSourceDraft(state.values.source).source === undefined}>
              {(hasNoSource) => (
                <form.SubmitButton
                  form={LINK_SOURCE_FORM_ID}
                  disabled={hasNoSource}
                  loadingLabel="Fetching…"
                  createLabel="Link & replace"
                  iconSlot={<GitBranch />}
                />
              )}
            </form.Subscribe>
          </>
        )}
      />
    </form.AppForm>
  );
}
