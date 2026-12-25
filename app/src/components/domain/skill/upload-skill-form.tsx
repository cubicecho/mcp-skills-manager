import { ApiErrorCode } from '@mcp-skills/shared';
import { useStore } from '@tanstack/react-form';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { InputField, useAppForm } from '@/components/app-form';
import { FileArchive } from '@/components/app-icons';
import { FileTree } from '@/components/file-tree';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import { FilePickerButton } from '@/components/ui/file-picker';
import { FormElement } from '@/components/ui/form-element';
import { FileText, Folder } from '@/components/ui/icons';
import { failedWith, isNotFound, type SkillDetail } from '@/lib/api';
import { formatCount, joinStats } from '@/lib/format';
import { useFindSkill, useImportSkill } from '@/lib/queries';
import { type NormalizedUpload, normalizeUploadFile, normalizeUploadFolder, SKILL_FILE } from '@/lib/skill-upload';
import { useToasts } from '@/lib/toast';
import { IDLE_IMPORT, type ImportStatus, validateSkillId } from './import-status';

/** What the reader is told when the skill to replace is not what it was. */
const STALE_MESSAGE = 'Nothing was replaced: someone else has changed that skill since. Replace it as it is now?';

/** What the reader is told when there is no skill of the name to replace any more. */
const GONE_MESSAGE = 'Nothing was replaced: that skill is gone. Importing makes a new one.';

/** The form's id, which the dialog's submit button names. */
export const UPLOAD_SKILL_FORM_ID = 'upload-skill-form';

/**
 * The form that uploads a skill from an `.md` file, a picked folder, or a `.zip` archive.
 *
 * @remarks
 * The client normalizes all three (unzipping in-browser) and posts one payload.
 * Rendered as a tab inside {@link NewSkillDialog}, which owns the dialog and the footer's
 * submit button (`form={UPLOAD_SKILL_FORM_ID}`); this reports its state through `onStatusChange`.
 */
export function UploadSkillForm({
  onStatusChange,
  onImported,
}: {
  /** Called with the form's state whenever it changes, and with `IDLE_IMPORT` when the form unmounts. */
  onStatusChange: (status: ImportStatus) => void;
  /** Called once the skill has been imported, before the app goes to it. */
  onImported: () => void;
}) {
  const toast = useToasts();
  const navigate = useNavigate();
  const importSkill = useImportSkill();
  const [upload, setUpload] = useState<NormalizedUpload | null>(null);
  const findSkill = useFindSkill();
  // The skill whose name an import was refused for, as it was then: what the reader is asked about replacing.
  const [taken, setTaken] = useState<SkillDetail>();
  const form = useAppForm({
    defaultValues: { name: '' },
    onSubmit: ({ value }) => {
      if (!upload || upload.error || importSkill.isPending) {
        return;
      }
      send(upload, value.name);
    },
  });

  /** Asks about the skill that has the name, as it is now. */
  const offerReplacing = async (skillName: string, isChanged: boolean) => {
    try {
      setTaken(await findSkill(skillName));
      if (isChanged) {
        toast.error(STALE_MESSAGE);
      }
    } catch (error) {
      if (isNotFound(error)) {
        setTaken(undefined);
        toast.error(GONE_MESSAGE);
        return;
      }
      toast.apiError(error);
    }
  };

  const send = (picked: NormalizedUpload, skillName: string, replaced?: SkillDetail) => {
    const replacing = replaced && { replace: true, skillId: replaced.id, baseVersion: replaced.version };
    importSkill.mutate(
      { name: skillName, format: picked.format, files: picked.files, ...replacing },
      {
        onSuccess: (skill) => {
          onImported();
          void navigate({ to: '/skills/$name', params: { name: skill.name } });
        },
        onError: (error) => {
          const isStale = failedWith(error, ApiErrorCode.StaleEdit);
          const isTaken = failedWith(error, ApiErrorCode.SkillExists);
          const isAskable = isStale || isTaken;
          if (isAskable) {
            void offerReplacing(skillName, isStale);
            return;
          }
          toast.apiError(error);
        },
      },
    );
  };

  const name = useStore(form.store, (state) => state.values.name);

  const nameValid = validateSkillId({ value: name }) === undefined;
  const ready = upload !== null && !upload.error && nameValid;
  const pending = importSkill.isPending;
  const dirty = upload !== null;

  useEffect(() => onStatusChange({ ready, pending, dirty }), [ready, pending, dirty, onStatusChange]);
  // Switching tabs unmounts this form and drops what was picked, so the dialog must stop guarding it.
  useEffect(() => () => onStatusChange(IDLE_IMPORT), [onStatusChange]);

  const stage = (normalize: () => NormalizedUpload) => {
    try {
      const result = normalize();
      setUpload(result);
      form.setFieldValue('name', result.defaultName);
    } catch (error) {
      // A corrupt archive throws while it is unpacked.
      toast.apiError(error);
      setUpload(null);
    }
  };

  const previewed = upload?.paths.map((path) => ({ path, type: 'file' as const })) ?? [];

  return (
    <FormElement id={UPLOAD_SKILL_FORM_ID} className="gap-4 py-4" onSubmit={() => void form.handleSubmit()}>
      <p className="text-sm text-muted-foreground">
        Import a single <Code>.md</Code> file, a folder (its <Code>SKILL.md</Code> plus supporting files), or a{' '}
        <Code>.zip</Code> archive that is unpacked into a directory skill.
      </p>
      <div className="grid grid-cols-2 gap-2">
        <FilePickerButton
          variant="outline"
          label="Choose .md or .zip"
          iconSlot={<FileText />}
          accept=".md,.markdown,.zip,application/zip"
          read="bytes"
          onPickMany={([file]) => file && stage(() => normalizeUploadFile(file))}
        />
        <FilePickerButton
          variant="outline"
          label="Choose folder"
          iconSlot={<Folder />}
          directory
          read="bytes"
          onPickMany={(files) => files.length > 0 && stage(() => normalizeUploadFolder(files))}
        />
      </div>

      {upload?.error && (
        <Alert variant="destructive" title="This upload can’t be imported" description={upload.error} />
      )}

      {upload && !upload.error && (
        <>
          <InputField
            form={form}
            name="name"
            label="Skill id"
            required
            validators={{ onMount: validateSkillId, onChange: validateSkillId }}
          />

          {taken?.name === name && (
            <Alert
              variant="warning"
              title={`There is already a skill named "${name}"`}
              description="Replacing it swaps its content and files for this upload. Its settings and workspaces are kept, and what it held stays in its version history."
              actionSlot={
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => send(upload, name, taken)}
                  content="Replace it"
                />
              }
            />
          )}

          <div className="flex flex-col gap-1">
            <span className="flex items-center gap-2 text-sm font-medium">
              {upload.format === 'dir' ? <FileArchive className="size-4" /> : <FileText className="size-4" />}
              {joinStats(
                upload.format === 'dir' ? 'Directory skill' : 'File skill',
                formatCount(upload.paths.length, 'file'),
              )}
            </span>
            <FileTree
              label="Files in the upload"
              // The tree sorts its entries, folders first; a pinned file is drawn above them.
              pinned={previewed.filter((file) => file.path === SKILL_FILE)}
              entries={previewed.filter((file) => file.path !== SKILL_FILE)}
              className="max-h-40 overflow-y-auto rounded-md border p-1"
            />
          </div>
        </>
      )}
    </FormElement>
  );
}
