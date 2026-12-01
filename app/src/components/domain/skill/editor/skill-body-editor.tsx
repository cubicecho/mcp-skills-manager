import { ApiErrorCode, normalizeTags } from '@mcp-skills/shared';
import { type Ref, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import { ComboboxField, InputField, useAppForm } from '@/components/app-form';
import { ConflictDialog, type ConflictField } from '@/components/domain/skill/editor/conflict-dialog';
import { EditorFrame, type EditorHandle } from '@/components/domain/skill/editor/editor-frame';
import { SkillFlags } from '@/components/domain/skill/editor/skill-flags';
import { MarkdownEditor } from '@/components/markdown-editor';
import { Code } from '@/components/ui/code';
import { useHotkey } from '@/components/ui/hotkey';
import type { SkillDetail } from '@/lib/api';
import { failedWith } from '@/lib/api';
import { useFormStore } from '@/lib/form-store';
import { useFetchSkill, useSkills, useUpdateSkill } from '@/lib/queries';
import { skillMarkdownPath } from '@/lib/skill';
import { useToasts } from '@/lib/toast';

/** What the editor changes. */
type EditedFields = Pick<SkillDetail, 'description' | 'body' | 'tags'>;

/**
 * Takes what the editor changes from a skill.
 *
 * @param skill - The skill.
 * @returns Its description, body and tags.
 */
function editedFields({ description, body, tags }: SkillDetail): EditedFields {
  return { description, body, tags };
}

/**
 * Renders tags to compare them.
 *
 * @param fields - What the editor holds, or a skill.
 * @returns One tag per line.
 */
function tagLines({ tags }: EditedFields): string {
  return tags.join('\n');
}

/**
 * Picks what differs from the skill the edits were made to, so a save leaves alone what the editor did not change.
 *
 * @param value - What the editor holds.
 * @param base - The skill.
 * @returns The fields that differ.
 */
function changedFields(value: EditedFields, base: SkillDetail): Partial<EditedFields> {
  return {
    ...(value.description === base.description ? {} : { description: value.description }),
    ...(value.body === base.body ? {} : { body: value.body }),
    ...(tagLines(value) === tagLines(base) ? {} : { tags: value.tags }),
  };
}

/**
 * Tells whether two sets of fields are the same.
 *
 * @param a - One set.
 * @param b - The other.
 * @returns True when they are.
 */
function isSameFields(a: EditedFields, b: EditedFields): boolean {
  return a.description === b.description && a.body === b.body && tagLines(a) === tagLines(b);
}

/**
 * Lists what the editor holds that differs from what someone else saved.
 *
 * @param mine - What the editor holds.
 * @param theirs - The skill as it is saved.
 * @returns The fields that differ.
 */
function conflictFields(mine: EditedFields, theirs: SkillDetail): ConflictField[] {
  const fields = [
    { label: 'Description', mine: mine.description, theirs: theirs.description },
    { label: 'Tags', mine: tagLines(mine), theirs: tagLines(theirs) },
    { label: 'Body', mine: mine.body, theirs: theirs.body },
  ];
  return fields.filter((field) => field.mine.trim() !== field.theirs.trim());
}

/** The editor for the skill's own Markdown: its description, tags and body, with its local settings between. */
export function SkillBodyEditor({
  skill,
  ref,
  onClose,
}: {
  /** The skill as last loaded: what the editor starts from, and follows while it holds no unsaved edits. */
  skill: SkillDetail;
  /** Lets the pane holding the editor ask whether it has unsaved edits. */
  ref?: Ref<EditorHandle>;
  /** Called when the reader leaves the editor for the preview. */
  onClose: () => void;
}) {
  const toast = useToasts();
  const update = useUpdateSkill(skill.id);
  const { data: allSkills } = useSkills();

  const fetchSkill = useFetchSkill(skill.id);
  // The skill the edits are made to. A later version saved by someone else replaces it only while nothing is unsaved.
  const [base, setBase] = useState(skill);
  // The skill as someone else saved it, once a save has been refused for it.
  const [theirs, setTheirs] = useState<SkillDetail>();

  const form = useAppForm({
    defaultValues: editedFields(base),
    onSubmit: ({ value }) => save(value, base),
  });
  const values = useFormStore(form.store, (state) => state.values);
  const { tags } = values;

  const startFrom = (next: SkillDetail) => {
    setBase(next);
    setTheirs(undefined);
    form.reset(editedFields(next));
  };

  const save = (value: EditedFields, from: SkillDetail) => {
    update.mutate(
      { ...changedFields(value, from), baseVersion: from.version },
      {
        onSuccess: (saved) => {
          toast.success('Skill saved');
          const isUntouched = isSameFields(form.state.values, value);
          if (isUntouched) {
            startFrom(saved);
          } else {
            setBase(saved);
            setTheirs(undefined);
          }
        },
        onError: async (error) => {
          if (failedWith(error, ApiErrorCode.StaleEdit) === false) {
            toast.apiError(error);
            return;
          }
          try {
            setTheirs(await fetchSkill());
          } catch (failure) {
            toast.apiError(failure);
          }
        },
      },
    );
  };

  useEffect(() => {
    if (skill.version <= base.version) {
      return;
    }
    const isUntouched = isSameFields(form.state.values, editedFields(base));
    if (isUntouched) {
      setBase(skill);
      form.reset(editedFields(skill));
    }
  }, [skill, base, form]);

  // Every tag already in use, so an existing one is picked rather than retyped with a new spelling.
  const tagOptions = useMemo(
    () =>
      normalizeTags([...(allSkills ?? []).flatMap((s) => s.tags), ...skill.tags])
        .sort((a, b) => a.localeCompare(b))
        .map((tag) => ({ value: tag, label: tag })),
    [allSkills, skill.tags],
  );
  const dirty = isSameFields(values, editedFields(base)) === false;
  useImperativeHandle(ref, () => ({ hasUnsavedChanges: () => dirty }), [dirty]);

  const submit = () => void form.handleSubmit();

  const canSave = dirty && update.isPending === false;
  // Always bound, so the browser's own save dialog stays shut while there is nothing to save.
  useHotkey(
    'mod+s',
    () => {
      if (canSave) {
        submit();
      }
    },
    { whileTyping: true },
  );

  return (
    <EditorFrame
      path={skillMarkdownPath(skill)}
      onSave={submit}
      onClose={onClose}
      saving={update.isPending}
      dirty={dirty}
      contentSlot={
        <>
          <ConflictDialog
            fields={theirs && conflictFields(values, theirs)}
            saving={update.isPending}
            onKeepMine={() => theirs && save(values, theirs)}
            onTakeTheirs={() => theirs && startFrom(theirs)}
            onClose={() => setTheirs(undefined)}
          />
          <InputField
            form={form}
            name="description"
            label="Description"
            description="Surfaced as the MCP tool and resource description."
            placeholder="One line telling the agent when to use this skill."
          />
          <ComboboxField
            multiple
            form={form}
            name="tags"
            label="Tags"
            description={
              <>
                Categories for organising and filtering skills. Written to the frontmatter <Code>tags</Code> key.
              </>
            }
            options={tagOptions}
            onCreateOption={(tag) => form.setFieldValue('tags', normalizeTags([...tags, tag]))}
            createLabel="Add tag"
            placeholder="Add tags…"
            searchPlaceholder="Find or add a tag…"
            searchLabel="Find or add a tag"
            popoverLabel="Tags"
            emptyMessage="No tags yet. Type one to add it."
          />
          <SkillFlags skill={skill} />
          <form.AppField name="body">
            {(field) => (
              <MarkdownEditor
                aria-label="Skill body"
                value={field.state.value}
                onValueChange={field.handleChange}
                onBlur={field.handleBlur}
                placeholder="# My skill…"
                emptySlot={<p className="text-foreground/60">Nothing to preview yet.</p>}
              />
            )}
          </form.AppField>
        </>
      }
    />
  );
}
