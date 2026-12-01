import type { SkillChange } from '@mcp-skills/shared';
import { useState } from 'react';
import { History } from '@/components/app-icons';
import { DialogLayout } from '@/components/dialog-layout';
import { TextDiff } from '@/components/domain/skill/text-diff';
import { EmptyState } from '@/components/empty-state';
import { ListItem } from '@/components/list-item';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { SkillDetail, SkillFile } from '@/lib/api';
import { describeError } from '@/lib/error-message';
import { formatAgo, formatDateTime } from '@/lib/format';
import { useRestoreSkillVersion, useSkillVersion, useSkillVersions } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** What made a version, as the list says it. */
const CHANGE_LABELS: Record<SkillChange, string> = {
  created: 'Created',
  imported: 'Imported',
  edited: 'Edited',
  files: 'Files changed',
  synced: 'Synced from Git',
  replaced: 'Replaced',
  restored: 'Restored',
};

/**
 * Renders a version's description, tags and body as one text, to compare.
 *
 * @param version - A version, or the skill as it is.
 * @returns The text.
 */
function contentText({ description, tags, body }: Pick<SkillDetail, 'description' | 'tags' | 'body'>): string {
  return `description: ${description}\ntags: ${tags.join(', ')}\n\n${body.trim()}`;
}

/**
 * Lists a version's files, one per line, to compare.
 *
 * @param files - The files.
 * @returns The text.
 */
function filesText(files: SkillFile[]): string {
  const listed = files.filter((file) => file.type === 'file');
  return listed.map((file) => `${file.path} (${file.size} bytes)`).join('\n');
}

/** The button that opens a skill's version history, where an earlier version is compared and put back. */
export function HistoryButton({
  skill,
}: {
  /** The skill as it is, which versions are compared against. */
  skill: SkillDetail;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Version history"
        onClick={() => setOpen(true)}
        iconSlot={<History />}
      />
      {open && <HistoryDialog skill={skill} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The versions before the current one, and the chosen one compared with the current one. */
function HistoryDialog({ skill, onClose }: { skill: SkillDetail; onClose: () => void }) {
  const toast = useToasts();
  const versions = useSkillVersions(skill.id);
  const [selected, setSelected] = useState<number | null>(null);
  const chosen = useSkillVersion(skill.id, selected);
  const restore = useRestoreSkillVersion();
  const linked = skill.source !== undefined;
  const failure = versions.error ?? chosen.error;

  const restoreSelected = () => {
    if (selected === null) {
      return;
    }
    restore.mutate(
      { skill, version: selected },
      {
        onSuccess: () => {
          toast.success(`Restored version ${selected}`);
          onClose();
        },
        onError: toast.apiError,
      },
    );
  };

  return (
    <DialogLayout
      open
      onOpenChange={(next) => {
        if (next === false) {
          onClose();
        }
      }}
      size="xl"
      title={`History of ${skill.name}`}
      description={`The current version is ${skill.version}. Restoring an earlier one makes a new version of it, and changes neither the skill's name nor its settings.`}
      contentSlot={
        <div className="flex flex-col gap-4">
          {failure && (
            <Alert variant="destructive" title="Couldn’t load the history" description={describeError(failure)} />
          )}
          {versions.data?.length === 0 && (
            <EmptyState
              icon={History}
              title="No earlier versions"
              description="One is kept each time the content is saved."
            />
          )}
          <div className="flex max-h-48 flex-col overflow-y-auto">
            {versions.data?.map(({ version, change, savedAt }) => (
              <ListItem
                key={version}
                title={`Version ${version}`}
                description={`${CHANGE_LABELS[change]} ${formatDateTime(savedAt)}`}
                meta={formatAgo(savedAt)}
                selected={version === selected}
                onClick={() => setSelected(version)}
              />
            ))}
          </div>
          {chosen.data && (
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">What restoring version {chosen.data.version} changes</span>
              <TextDiff
                label={`Version ${chosen.data.version} against the current one`}
                before={contentText(skill)}
                after={contentText(chosen.data)}
              />
              {filesText(skill.files) !== filesText(chosen.data.files) && (
                <TextDiff
                  label={`Files of version ${chosen.data.version} against the current ones`}
                  before={filesText(skill.files)}
                  after={filesText(chosen.data.files)}
                />
              )}
            </div>
          )}
        </div>
      }
      footerSlot={linked && <span className="text-sm text-muted-foreground">Unlink it from Git to restore.</span>}
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" onClick={close} content="Close" />
          <Button
            disabled={linked || chosen.data === undefined || restore.isPending}
            onClick={restoreSelected}
            content="Restore"
          />
        </>
      )}
    />
  );
}
