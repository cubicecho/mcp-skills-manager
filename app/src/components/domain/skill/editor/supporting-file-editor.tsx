import { ApiErrorCode } from '@mcp-skills/shared';
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useAppForm } from '@/components/app-form';
import { ConflictDialog } from '@/components/domain/skill/editor/conflict-dialog';
import { EditorFrame, type EditorHandle } from '@/components/domain/skill/editor/editor-frame';
import { FileLoadState } from '@/components/domain/skill/editor/file-load-state';
import { MarkdownEditor } from '@/components/markdown-editor';
import { useHotkey } from '@/components/ui/hotkey';
import { failedWith, isNotFound } from '@/lib/api';
import { useFormStore } from '@/lib/form-store';
import { useFetchSkill, useSkillFileContent, useWriteSkillFile } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** A file's text, and the skill's version it was read at. */
interface FileBase {
  text: string;
  version: number;
}

/** The file as someone else left it; with no text when they deleted it. */
interface Theirs {
  text: string | null;
  version: number;
}

/** The editor for a supporting `.md` file's contents. */
export function SupportingFileEditor({
  skillName,
  path,
  ref,
  onClose,
  onGone,
}: {
  /** The skill the file belongs to. */
  skillName: string;
  /** The file's path relative to the skill root. */
  path: string;
  /** Lets the pane holding the editor ask whether it has unsaved edits. */
  ref?: Ref<EditorHandle>;
  /** Called when the reader leaves the editor for the preview. */
  onClose: () => void;
  /** Called when the file was deleted by someone else, and the reader leaves it so. Keep it the same between renders. */
  onGone: () => void;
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
  const [theirs, setTheirs] = useState<Theirs>();
  // Their deletion has been taken: the edits are dropped, and the file is left.
  const [isLeaving, setIsLeaving] = useState(false);
  const fetchSkill = useFetchSkill(skillName);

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
          try {
            setTheirs(await fetchTheirs());
          } catch (failure) {
            toast.apiError(failure);
          }
        },
      },
    );
  };

  /** Fetches the file as it is now, or the version it is gone at. */
  const fetchTheirs = async (): Promise<Theirs> => {
    const { data: latest, error } = await file.refetch();
    if (isNotFound(error)) {
      const { version: goneAt } = await fetchSkill();
      return { text: null, version: goneAt };
    }
    if (error !== null || latest === undefined) {
      throw error ?? new Error(`Couldn’t read ${path}`);
    }
    return { text: latest.content, version: latest.version };
  };

  const takeTheirs = () => {
    if (theirs === undefined) {
      return;
    }
    const { text: theirText, version: theirVersion } = theirs;
    setTheirs(undefined);
    if (theirText === null) {
      setIsLeaving(true);
      return;
    }
    setBase({ text: theirText, version: theirVersion });
    form.reset({ content: theirText });
  };

  // Once the editor has said it holds no edits, so nothing asks about them.
  useEffect(() => {
    if (isLeaving) {
      onGone();
    }
  }, [isLeaving, onGone]);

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
  const dirty = isLeaving === false && base !== undefined && content !== base.text;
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
            fields={theirs && [{ label: path, mine: content, theirs: theirs.text ?? '' }]}
            isDeleted={theirs?.text === null}
            saving={write.isPending}
            onKeepMine={() => save(content, theirs?.version)}
            onTakeTheirs={takeTheirs}
            onClose={() => setTheirs(undefined)}
          />
          {/* A file deleted under unsaved edits is asked about when they are saved. */}
          {isNotFound(file.error) && dirty ? null : (
            <FileLoadState
              file={file}
              describeBinary={(size) => `This file is binary (${size}) and cannot be edited here.`}
            />
          )}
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
