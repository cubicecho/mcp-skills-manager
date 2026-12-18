// The whole-server backup: download every skill — and by scope the workspaces and the settings —
// as one .zip, or restore a backup the server made.
import type { BackupReport, BackupScope } from '@mcp-skills/shared';
import { useStore } from '@tanstack/react-form';
import { useState } from 'react';
import { useAppForm } from '@/components/app-form';
import { FileArchive, Save } from '@/components/app-icons';
import { DialogLayout } from '@/components/dialog-layout';
import { ToggleRow } from '@/components/domain/toggle-row';
import { Button } from '@/components/ui/button';
import { DownloadButton } from '@/components/ui/download-button';
import { FilePickerButton } from '@/components/ui/file-picker';
import type { PickedFile } from '@/components/ui/file-picker-base';
import { FileText, Folder, Upload } from '@/components/ui/icons';
import { RadioGroupField } from '@/components/ui/radio-group-field';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { exportBackup } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { isKeyOf } from '@/lib/is-key-of';
import { useImportBackup } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** The dialog's tabs, with the label each shows. */
const TAB_LABELS = { export: 'Export', import: 'Restore' } as const;
/** One of the dialog's tabs. */
type Tab = keyof typeof TAB_LABELS;

/** What the export form starts with: a whole backup. */
const EXPORT_DEFAULTS: { scope: BackupScope } = { scope: 'all' };

/** The scopes an export can carry, each with what it means to whoever picks it. */
const SCOPE_OPTIONS = [
  {
    value: 'skills',
    label: 'Skills only',
    iconSlot: <FileText className="size-4" />,
    description: 'Every skill as files. Shareable, safe to put in a git repo.',
  },
  {
    value: 'with-workspaces',
    label: 'Skills + workspaces',
    iconSlot: <Folder className="size-4" />,
    description: 'Adds the workspaces, for sharing a set of skills between people.',
  },
  {
    value: 'all',
    label: 'Everything',
    iconSlot: <Save className="size-4" />,
    description:
      'Adds the server settings, which may be sensitive. Accounts, sessions and API keys are never included.',
  },
] as const;

/**
 * The name a backup downloads as, the way the server names it: the scope and the day.
 *
 * @param scope - What the archive carries.
 * @param [now] - When it is made.
 * @returns The file name.
 */
function backupFileName(scope: BackupScope, now: Date = new Date()): string {
  return `mcp-skills-backup-${scope}-${now.toISOString().slice(0, 10)}.zip`;
}

/**
 * One result line of a report: what it is about, what came of it, and why when it matters.
 *
 * @param name - The skill or workspace.
 * @param result - What it came to.
 * @param detail - The specifics, when there are any.
 * @returns The line.
 */
function ReportLine({ name, result, detail }: { name: string; result: string; detail?: string | undefined }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span className="font-medium">{name}</span>
      <span>{result}</span>
      {detail !== undefined && <span className="text-muted-foreground">{detail}</span>}
    </li>
  );
}

/**
 * Sums a restore's skill outcomes the way the CLI does: everything that is not in, counted together.
 *
 * @param report - What the restore did.
 * @returns The summary line.
 */
function reportSummary(report: BackupReport): string {
  const count = (result: string) => report.skills.filter((skill) => skill.result === result).length;
  const notImported = count('differs') + count('failed') + count('skipped');
  return (
    `${count('added')} added, ${count('replaced')} replaced, ` +
    `${count('unchanged')} unchanged, ${count('synced') + count('linked')} ` +
    `synced, ${notImported} not imported`
  );
}

/**
 * What a restore did, as the report the server answered with.
 *
 * @param report - The report.
 * @returns The view.
 */
function ReportView({ report }: { report: BackupReport }) {
  return (
    <div className="flex flex-col gap-4 py-4">
      <p className="text-sm text-muted-foreground">
        Restored a backup this server made on {new Date(report.manifest.exportedAt).toLocaleDateString()} (version{' '}
        {report.manifest.serverVersion}, carrying {report.manifest.scope}).
      </p>
      <ul className="flex flex-col gap-1.5" aria-label="Skills">
        {report.skills.map((skill) => (
          <ReportLine key={skill.name} name={skill.name} result={skill.result} detail={skill.detail} />
        ))}
      </ul>
      {report.workspaces !== undefined && (
        <ul className="flex flex-col gap-1.5" aria-label="Workspaces">
          {report.workspaces.map((workspace) => (
            <ReportLine
              key={workspace.slug}
              name={`workspace ${workspace.slug}`}
              result={workspace.result}
              detail={workspace.detail}
            />
          ))}
        </ul>
      )}
      {report.settings !== undefined && (
        <ul aria-label="Settings">
          <ReportLine name="settings" result={report.settings.result} detail={report.settings.detail} />
        </ul>
      )}
      <p className="text-sm text-muted-foreground">{reportSummary(report)}</p>
    </div>
  );
}

/**
 * The whole-server backup dialog: export an archive at a scope you choose, or restore one you have,
 * replacing skills that differ only when you say so.
 */
export function BackupDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  /** Called with the state the dialog asks for; `false` on cancel and once it is done. */
  onOpenChange: (open: boolean) => void;
}) {
  const toast = useToasts();
  const importBackup = useImportBackup();
  const [tab, setTab] = useState<Tab>('export');
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [replace, setReplace] = useState(false);
  const [report, setReport] = useState<BackupReport | null>(null);

  const exportForm = useAppForm({ defaultValues: EXPORT_DEFAULTS });
  const scope = useStore(exportForm.store, (state) => state.values.scope);
  const pending = importBackup.isPending;

  const restore = () => {
    if (picked?.blob === undefined) {
      return;
    }
    importBackup.mutate(
      { zip: picked.blob, replace },
      {
        onSuccess: setReport,
        onError: (error) => toast.apiError(error),
      },
    );
  };

  return (
    <DialogLayout
      open={open}
      onOpenChange={onOpenChange}
      title="Server backup"
      description="Download every skill — and by scope the workspaces and the settings — as one .zip, or restore a backup you have."
      hasUnsavedChanges={() => picked !== null && report === null}
      contentSlot={
        <Tabs value={tab} onValueChange={(value) => isKeyOf(TAB_LABELS, value) && setTab(value)}>
          <TabsList className="w-full">
            <TabsTrigger value="export">{TAB_LABELS.export}</TabsTrigger>
            <TabsTrigger value="import">{TAB_LABELS.import}</TabsTrigger>
          </TabsList>
          <TabsContent value="export">
            <div className="flex flex-col gap-4 py-4">
              <p className="text-sm text-muted-foreground">
                The archive holds every skill as a folder with its <code>SKILL.md</code> and files. A skill linked to a
                git repo carries its link, so restoring it syncs from the repo instead of copying bytes.
              </p>
              <RadioGroupField
                form={exportForm}
                name="scope"
                label="What to include"
                variant="card"
                options={SCOPE_OPTIONS}
              />
            </div>
          </TabsContent>
          <TabsContent value="import">
            {report !== null ? (
              <ReportView report={report} />
            ) : (
              <div className="flex flex-col gap-4 py-4">
                <p className="text-sm text-muted-foreground">
                  Pick a backup <code>.zip</code>. Skills the server holds that differ from it are left alone unless you
                  ask for them to be replaced.
                </p>
                {/* `read="none"` hands the file over unread, so fetch streams it from disk: a backup of any size. */}
                <FilePickerButton
                  variant="outline"
                  label="Choose a backup .zip"
                  iconSlot={<FileArchive />}
                  accept=".zip,application/zip"
                  read="none"
                  onPickMany={([file]) => file && setPicked(file)}
                />
                {picked !== null && (
                  <p className="text-sm">
                    {picked.name} <span className="text-muted-foreground">({formatBytes(picked.size)})</span>
                  </p>
                )}
                <ToggleRow
                  title="Replace skills that differ"
                  description="Skills that differ from the backup are replaced with it. Their version history is kept."
                  checked={replace}
                  disabled={pending}
                  onCheckedChange={setReplace}
                />
              </div>
            )}
          </TabsContent>
        </Tabs>
      }
      footerActionsSlot={(close) => (
        <>
          {report === null && <Button type="button" variant="outline" onClick={close} content="Cancel" />}
          {tab === 'export' ? (
            <DownloadButton
              label="Download backup"
              size="default"
              source={() => exportBackup(scope)}
              filename={backupFileName(scope)}
              mimeType="application/zip"
              onError={(error) => toast.apiError(error)}
            />
          ) : report !== null ? (
            <Button type="button" onClick={close} content="Done" />
          ) : (
            <Button
              type="button"
              disabled={picked?.blob === undefined || pending}
              onClick={restore}
              content={pending ? 'Restoring…' : 'Restore backup'}
              iconSlot={<Upload />}
            />
          )}
        </>
      )}
    />
  );
}
