import { DialogLayout } from '@/components/dialog-layout';
import { TextDiff } from '@/components/domain/skill/text-diff';
import { Button } from '@/components/ui/button';

/** One thing both sides have changed. */
export interface ConflictField {
  label: string;
  /** What the editor holds. */
  mine: string;
  /** What is saved. */
  theirs: string;
}

/** Asks what becomes of unsaved edits when what they were made to has been saved by someone else meanwhile. */
export function ConflictDialog({
  fields,
  saving,
  onKeepMine,
  onTakeTheirs,
  onClose,
}: {
  /** What differs; undefined while there is no conflict, which keeps the dialog shut. */
  fields: ConflictField[] | undefined;
  /** A save is in flight, so neither button acts. */
  saving: boolean;
  /** Saves what the editor holds over what is saved. */
  onKeepMine: () => void;
  /** Drops what the editor holds for what is saved. */
  onTakeTheirs: () => void;
  /** Goes back to the editor, changing nothing. */
  onClose: () => void;
}) {
  return (
    <DialogLayout
      open={fields !== undefined}
      onOpenChange={(open) => {
        if (open === false) {
          onClose();
        }
      }}
      size="xl"
      title="Someone else changed this"
      description="It was saved by someone else while you were editing. Lines marked + are yours, lines marked - are theirs. Whichever you drop stays in the version history if it was ever saved."
      contentSlot={
        <div className="flex flex-col gap-4">
          {(fields ?? []).map(({ label, mine, theirs }) => (
            <div key={label} className="flex flex-col gap-1">
              <span className="text-sm font-medium">{label}</span>
              <TextDiff label={`${label}: theirs against yours`} before={theirs} after={mine} />
            </div>
          ))}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" onClick={close} content="Keep editing" />
          <Button variant="outline" disabled={saving} onClick={onTakeTheirs} content="Take theirs" />
          <Button disabled={saving} onClick={onKeepMine} content="Keep mine" />
        </>
      )}
    />
  );
}
