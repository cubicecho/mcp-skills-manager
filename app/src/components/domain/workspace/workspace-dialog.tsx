import { ApiErrorCode } from '@mcp-skills/shared';
import { useState } from 'react';
import {
  ComboboxField,
  InputField,
  type SelectEntry,
  SelectField,
  SwitchField,
  TextareaField,
  useAppForm,
} from '@/components/app-form';
import { DialogLayout } from '@/components/dialog-layout';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import { FormElement } from '@/components/ui/form-element';
import { failedWith, type Workspace } from '@/lib/api';
import { useCreateWorkspace, useLatestWorkspace, useSkills, useUpdateWorkspace } from '@/lib/queries';
import { SKILL_TOOL_MODE_LABELS, SKILL_TOOL_MODES } from '@/lib/skill-tool-mode';
import { useToasts } from '@/lib/toast';

const WORKSPACE_FORM_ID = 'workspace-form';

/** Sentinel select value meaning "no override — inherit the global setting". */
const INHERIT = 'inherit';

/** The tool-exposure choices: inherit, then every skill-tool mode. */
const TOOL_MODE_OPTIONS: SelectEntry[] = [
  { value: INHERIT, label: 'Inherit global setting' },
  ...SKILL_TOOL_MODES.map((mode) => ({ value: mode, label: SKILL_TOOL_MODE_LABELS[mode] })),
];

/** What a workspace dialog is given. */
interface Props {
  open: boolean;
  /** Called with the state the dialog asks for; `false` on cancel and once the workspace is saved. */
  onOpenChange: (open: boolean) => void;
  /** Provided when editing an existing workspace; omitted when creating. */
  workspace?: Workspace;
}

/** The fields, in the order they are drawn. */
const FIELD_NAMES = ['name', 'description', 'enabled', 'toolMode', 'skillIds'] as const;
/** A field of the form. */
type FieldName = (typeof FIELD_NAMES)[number];

/** What each field is called. */
const FIELD_LABELS = {
  name: 'Name',
  description: 'Description',
  enabled: 'Enabled',
  toolMode: 'MCP tool exposure',
  skillIds: 'Skills',
} as const satisfies Record<FieldName, string>;

/** What the form holds. */
interface FormValues {
  name: string;
  description: string;
  enabled: boolean;
  toolMode: string;
  skillIds: string[];
}

/**
 * Reads what the form starts from.
 *
 * @param [workspace] - The workspace that is edited; left out for a new one.
 * @returns The values.
 */
function valuesOf(workspace?: Workspace): FormValues {
  return {
    name: workspace?.name ?? '',
    description: workspace?.description ?? '',
    enabled: workspace?.enabled ?? true,
    // `inherit` (no override) vs a concrete skill-tool mode for this workspace's endpoint.
    toolMode: workspace?.skillToolMode ?? INHERIT,
    skillIds: workspace?.skills.map((skill) => skill.id) ?? [],
  };
}

/**
 * Lists the fields in which two sets of values differ.
 *
 * @param a - One set.
 * @param b - The other.
 * @returns The fields, in the order they are drawn.
 */
function differingFields(a: FormValues, b: FormValues): FieldName[] {
  return FIELD_NAMES.filter((name) => JSON.stringify(a[name]) !== JSON.stringify(b[name]));
}

/**
 * Checks that a workspace name was typed.
 *
 * @param field - The field's state.
 * @param field.value - The name as typed.
 * @returns The error to show, or `undefined` when the name is not blank.
 */
export function requireWorkspaceName({ value }: { value: string }): string | undefined {
  return value.trim() ? undefined : 'Give the workspace a name.';
}

/** The dialog that creates or edits a workspace: name, description, enabled flag, tool exposure and member skills. */
export function WorkspaceDialog({ open, onOpenChange, workspace }: Props) {
  const toast = useToasts();
  const isEdit = workspace !== undefined;
  const { data: skills } = useSkills();
  const createWorkspace = useCreateWorkspace();
  const updateWorkspace = useUpdateWorkspace();
  const readLatest = useLatestWorkspace();

  /** The workspace the edits are based on: as it was when the dialog opened, or when it was last loaded again. */
  const [base, setBase] = useState(workspace);
  /** Whether a save was refused, as the workspace has changed since `base`. */
  const [isStale, setIsStale] = useState(false);
  /** The fields that both sides had changed when the workspace was last loaded again. */
  const [clashes, setClashes] = useState<FieldName[]>([]);

  const form = useAppForm({
    defaultValues: valuesOf(base),
    onSubmit: async ({ value }) => {
      // The sentinel is not a mode, so it finds none: no override.
      const mode = SKILL_TOOL_MODES.find((candidate) => candidate === value.toolMode);
      const { toolMode: _toolMode, ...body } = value;
      try {
        if (base) {
          // null clears the override (inherit); a value sets it.
          const all = { ...body, skillToolMode: mode ?? null };
          const changed = differingFields(value, valuesOf(base)).map((name) =>
            name === 'toolMode' ? 'skillToolMode' : name,
          );
          // Only what was changed: a name sent again would move the endpoint of a workspace with a slug of its own.
          const changes = Object.fromEntries(changed.map((name) => [name, all[name]]));
          await updateWorkspace.mutateAsync({ workspace: base, changes });
        } else {
          await createWorkspace.mutateAsync({ ...body, skillToolMode: mode });
        }
        onOpenChange(false);
      } catch (error) {
        if (failedWith(error, ApiErrorCode.StaleEdit)) {
          setIsStale(true);
          return;
        }
        toast.apiError(error);
      }
    },
  });

  /** Puts the workspace as it is now under the edits: a field that was not edited takes its new value. */
  const loadLatest = async () => {
    if (base === undefined) {
      return;
    }
    try {
      const latest = await readLatest(base.id);
      if (latest === undefined) {
        toast.error('That workspace has been deleted. Copy anything you want to keep.');
        return;
      }
      const before = valuesOf(base);
      const after = valuesOf(latest);
      const mine = differingFields(form.state.values, before);
      const theirs = differingFields(after, before);
      for (const name of theirs.filter((candidate) => mine.includes(candidate) === false)) {
        form.setFieldValue(name, after[name]);
      }
      setClashes(
        theirs.filter((name) => mine.includes(name) && differingFields(form.state.values, after).includes(name)),
      );
      setBase(latest);
      setIsStale(false);
    } catch (error) {
      toast.apiError(error);
    }
  };

  return (
    <form.AppForm>
      <DialogLayout
        open={open}
        onOpenChange={onOpenChange}
        title={isEdit ? `Edit workspace "${base?.name}"` : 'New workspace'}
        description={
          <>
            A workspace serves a chosen subset of skills at its own endpoint <Code>/mcp/w/&lt;slug&gt;</Code>.
          </>
        }
        hasUnsavedChanges={() => form.state.isDefaultValue === false}
        contentSlot={
          <FormElement id={WORKSPACE_FORM_ID} className="min-w-0 gap-4 py-1" onSubmit={() => void form.handleSubmit()}>
            {isStale && (
              <Alert
                variant="warning"
                title="Someone else changed this workspace"
                description="Not saved. Load the latest: your changes stay."
                actionSlot={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void loadLatest()}
                    content="Load the latest"
                  />
                }
              />
            )}
            {clashes.length > 0 && (
              <Alert
                variant="warning"
                title="You both changed this"
                description={`Saving replaces theirs with yours: ${clashes.map((name) => FIELD_LABELS[name]).join(', ')}.`}
              />
            )}
            <InputField
              form={form}
              name="name"
              label={FIELD_LABELS.name}
              required
              autoFocus
              placeholder="Backend"
              validators={{ onChange: requireWorkspaceName, onSubmit: requireWorkspaceName }}
              description={
                isEdit ? (
                  <>
                    URL: <Code>{base?.path}</Code> (renaming re-derives the slug)
                  </>
                ) : undefined
              }
            />
            <TextareaField
              form={form}
              name="description"
              label={FIELD_LABELS.description}
              placeholder="Optional summary of what this workspace is for."
              rows={2}
            />
            <SwitchField
              form={form}
              name="enabled"
              label={FIELD_LABELS.enabled}
              description="Disabled workspaces 404 their endpoint."
            />
            <SelectField
              form={form}
              name="toolMode"
              label={FIELD_LABELS.toolMode}
              options={TOOL_MODE_OPTIONS}
              description="How this workspace’s endpoint advertises skills as tools. Inherit uses the global default from Settings."
            />
            <ComboboxField
              multiple
              form={form}
              name="skillIds"
              label={FIELD_LABELS.skillIds}
              description="The skills this workspace’s endpoint serves."
              placeholder="Select skills…"
              searchPlaceholder="Search skills…"
              searchLabel="Search skills"
              popoverLabel="Skills"
              emptyMessage="No skills to add yet."
              options={(skills ?? []).map((skill) => ({
                value: skill.id,
                label: skill.name,
                hint: skill.description || undefined,
              }))}
            />
          </FormElement>
        }
        footerActionsSlot={(close) => (
          <>
            <Button type="button" variant="outline" onClick={close} content="Cancel" />
            <form.SubmitButton
              form={WORKSPACE_FORM_ID}
              loadingLabel="Saving…"
              isEdit={isEdit}
              createLabel="Create"
              editLabel="Save"
            />
          </>
        )}
      />
    </form.AppForm>
  );
}
