import { useNavigate } from '@tanstack/react-router';
import { FilePlus, FolderPlus, FolderUp } from '@/components/app-icons';
import { DeleteSkillButton } from '@/components/domain/skill/delete-skill-button';
import { HistoryButton } from '@/components/domain/skill/editor/history-button';
import { LinkSourceButton } from '@/components/domain/skill/editor/link-source-button';
import { RenameButton } from '@/components/domain/skill/editor/rename-button';
import { useFileErrors } from '@/components/domain/skill/editor/use-file-errors';
import { useSyncNow } from '@/components/domain/skill/editor/use-sync-now';
import { Button } from '@/components/ui/button';
import { DownloadButton } from '@/components/ui/download-button';
import { FilePickerButton } from '@/components/ui/file-picker';
import type { PickedFile } from '@/components/ui/file-picker-base';
import { RefreshCw } from '@/components/ui/icons';
import { Spinner } from '@/components/ui/spinner';
import type { SkillDetail } from '@/lib/api';
import { exportSkill } from '@/lib/api';
import { formatCount } from '@/lib/format';
import { useUploadSkillFiles } from '@/lib/queries';
import { pickedToSkillFileContent } from '@/lib/skill-upload';
import { useToasts } from '@/lib/toast';

/** What the reader is told when an upload would replace a file that is not what it was. */
const STALE_UPLOAD =
  'Someone else has changed one of these files. It was not replaced, nor were the files after it added.';

/** The look every button in the toolbar shares. */
const TOOLBAR_BUTTON = { variant: 'ghost', size: 'icon-sm' } as const;

/**
 * The buttons over a skill's file list: add or upload files, export, history, link to a git repo, rename and delete.
 *
 * @remarks
 * A skill linked to a git source has a Sync button in place of the ones that change its content.
 */
export function SkillToolbar({
  skill,
  onNewFile,
  onNewFolder,
}: {
  /** The skill the buttons act on. */
  skill: SkillDetail;
  /** Called to ask for a new file's path, at the skill root. */
  onNewFile: () => void;
  /** Called to ask for a new folder's path, at the skill root. */
  onNewFolder: () => void;
}) {
  const toast = useToasts();
  const navigate = useNavigate();
  const uploadFiles = useUploadSkillFiles();
  const onFailure = useFileErrors(skill.id, STALE_UPLOAD);
  const syncNow = useSyncNow(skill.id);
  const linked = skill.source !== undefined;
  const busy = uploadFiles.isPending;

  const upload = (files: PickedFile[]) => {
    if (busy) {
      return;
    }
    uploadFiles.mutate(
      { skill, files: files.map(pickedToSkillFileContent) },
      { onSuccess: () => toast.success(`Added ${formatCount(files.length, 'file')}`), onError: onFailure },
    );
  };

  // A skill that no longer exists has nothing to save to, so leaving it is not asked about.
  const leaveDeleted = () => {
    toast.success(`Deleted ${skill.name}`);
    void navigate({ to: '/', ignoreBlocker: true });
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {linked ? (
        <Button
          {...TOOLBAR_BUTTON}
          aria-label="Sync from Git"
          hint={syncNow.pending ? 'Syncing…' : undefined}
          disabled={syncNow.pending}
          onClick={syncNow.sync}
          // Not `loading`, which disables the button outright and takes the hint's tooltip with it.
          iconSlot={syncNow.pending ? <Spinner /> : <RefreshCw />}
        />
      ) : (
        <>
          <Button
            {...TOOLBAR_BUTTON}
            aria-label="New file"
            disabled={busy}
            onClick={onNewFile}
            iconSlot={<FilePlus />}
          />
          <Button
            {...TOOLBAR_BUTTON}
            aria-label="New folder"
            disabled={busy}
            onClick={onNewFolder}
            iconSlot={<FolderPlus />}
          />
          <FilePickerButton {...TOOLBAR_BUTTON} label="Add files" multiple read="bytes" onPickMany={upload} />
          <FilePickerButton
            {...TOOLBAR_BUTTON}
            label="Add folder"
            iconSlot={<FolderUp />}
            directory
            read="bytes"
            onPickMany={upload}
          />
        </>
      )}
      <DownloadButton
        {...TOOLBAR_BUTTON}
        label="Export .zip"
        filename={`${skill.name}.zip`}
        source={() => exportSkill(skill.id)}
        onError={toast.apiError}
      />
      <HistoryButton skill={skill} />
      {!linked && <LinkSourceButton skill={skill} />}
      <RenameButton skill={skill} />
      <DeleteSkillButton skill={skill} onDeleted={leaveDeleted} />
    </div>
  );
}
