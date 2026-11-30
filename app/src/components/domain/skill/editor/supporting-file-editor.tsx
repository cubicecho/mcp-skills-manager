import { ApiErrorCode } from '@mcp-skills/shared';
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useAppForm } from '@/components/app-form';
import { ConflictDialog } from '@/components/domain/skill/editor/conflict-dialog';
import { EditorFrame, type EditorHandle } from '@/components/domain/skill/editor/editor-frame';
import { FileLoadState } from '@/components/domain/skill/editor/file-load-state';
import { MarkdownEditor } from '@/components/markdown-editor';
import { useHotkey } from '@/components/ui/hotkey';
import { failedWith } from '@/lib/api';
import { useFormStore } from '@/lib/form-store';
import { useSkillFileContent, useWriteSkillFile } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** A file's text, and the skill's version it was read at. */
interface FileBase {
  text: string;
  version: number;
}

/** The editor for a supporting `.md` file's contents. */
export function SupportingFileEditor({
  skillName,
  path,
  ref,
  onClose,
}: {
  /** The skill the file belongs to. */
  skillName: string;
  /** The file's path relative to the skill root. */
  path: string;
  /** Lets the pane holding the editor ask whether it has unsaved edits. */
  ref?: Ref<EditorHandle>;
  /** Called when the reader leaves the editor for the preview. */
  onClose: () => void;
}) {
  const toast = useToasts();
  const file = useSkillFileContent(skillName, path);
  const { data } = file;
  const write = useWriteSkillFile(skillName);
  const text = data && !data.binary ? data.content : undefined;
  const version = data?.version;
  // What the edits are made to: the file's text, and the version it was read at. Unset until the file arrives.
  const [base, setBase] = useState<FileBase>();
  // The file as someone else saved it, once a save has been refused for it.
  const [theirs, setTheirs] = useState<FileBase>();

  const form = useAppForm({
    defaultValues: { content: base?.text ?? '' },
    onSubmit: ({ value }) => save(value.content, base?.version),
  });

  const save = (written: string, baseVersion: number | undefined) => {
    write.mutate(
      { path, content: written, encoding: 'utf8', baseVersion },
      {
        onSuccess: (skill) => {
          toast.success(`Saved ${path}`);
          setBase({ text: written, version: skill.version });
          setTheirs(undefined);
        },
        onError: async (error) => {
          if (failedWith(error, ApiErrorCode.StaleEdit) === false) {
            toast.apiError(error);
            return;
          }
          const { data: latest, error: failure } = await file.refetch();
          if (failure !== null || latest === undefined) {
            toast.apiError(failure);
            return;
          }
          setTheirs({ text: latest.content, version: latest.version });
        },
      },
    );
  };

  const takeTheirs = () => {
    if (theirs !== undefined) {
      setBase(theirs);
      form.reset({ content: theirs.text });
      setTheirs(undefined);
    }
  };

  const baseNow = useRef(base);
  baseNow.current = base;

  // The file arrives after the form exists, and again when a refetch finds it changed. Unsaved edits outlive that, and
  // stay edits to what they were made to: saving them over someone else's is refused, and asked about.
  useEffect(() => {
    if (text === undefined || version === undefined) {
      return;
    }
    const from = baseNow.current;
    const untouched = from === undefined || form.state.values.content === from.text;
    if (untouched) {
      form.reset({ content: text });
    }
    if (untouched || from.text === text) {
      setBase({ text, version });
    }
  }, [text, version, form]);

  const content = useFormStore(form.store, (state) => state.values.content);
  const dirty = base !== undefined && content !== base.text;
  useImperativeHandle(ref, () => ({ hasUnsavedChanges: () => dirty }), [dirty]);

  const submit = () => void form.handleSubmit();

  const canSave = dirty && write.isPending === false;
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
      path={path}
      onSave={submit}
      onClose={onClose}
      saving={write.isPending}
      dirty={dirty}
      contentSlot={
        <>
          <ConflictDialog
            fields={theirs && [{ label: path, mine: content, theirs: theirs.text }]}
            saving={write.isPending}
            onKeepMine={() => save(content, theirs?.version)}
            onTakeTheirs={takeTheirs}
            onClose={() => setTheirs(undefined)}
          />
          <FileLoadState
            file={file}
            describeBinary={(size) => `This file is binary (${size}) and cannot be edited here.`}
          />
          {base !== undefined && (
            <form.AppField name="content">
              {(field) => (
                <MarkdownEditor
                  aria-label={path}
                  value={field.state.value}
                  onValueChange={field.handleChange}
                  onBlur={field.handleBlur}
                  emptySlot={<p className="text-foreground/60">Nothing to preview yet.</p>}
                />
              )}
            </form.AppField>
          )}
        </>
      }
    />
  );
}
