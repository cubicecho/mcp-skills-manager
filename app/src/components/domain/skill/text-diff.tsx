import { diffLines } from 'diff';
import { useMemo } from 'react';
import { cn } from '@/lib/utils';

/** How a line of a diff reads: to the eye, and to a screen reader. */
const LINE_KINDS = {
  added: { mark: '+', label: 'Added', className: 'bg-positive/15' },
  removed: { mark: '-', label: 'Removed', className: 'bg-negative/15' },
  same: { mark: ' ', label: '', className: '' },
} as const;

/** One line of a diff. */
export interface DiffLine {
  kind: keyof typeof LINE_KINDS;
  text: string;
}

/**
 * Compares two texts line by line, blank lines around them aside.
 *
 * @param before - The text compared against.
 * @param after - The other text.
 * @returns Every line of both, in order.
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  // An empty text is no line, rather than one that is empty.
  const [from, to] = [before, after].map((text) => (text.trim() === '' ? '' : `${text.trim()}\n`));
  return diffLines(from ?? '', to ?? '').flatMap((part) => {
    const kind = part.added ? 'added' : part.removed ? 'removed' : 'same';
    const lines = part.value.replace(/\n$/, '').split('\n');
    return lines.map((text): DiffLine => ({ kind, text }));
  });
}

/** Two texts compared line by line: what only the first has is removed, what only the second has is added. */
export function TextDiff({
  before,
  after,
  label,
}: {
  before: string;
  after: string;
  /** Names the comparison. */
  label: string;
}) {
  const lines = useMemo(() => lineDiff(before, after), [before, after]);
  return (
    <section
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls has to be reachable by keyboard
      tabIndex={0}
      className="max-h-80 overflow-auto rounded-md border font-mono text-xs"
    >
      {lines.map(({ kind, text }, index) => {
        const { mark, label: spoken, className } = LINE_KINDS[kind];
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a line has no identity but its place
          <div key={index} className={cn('flex gap-2 px-2 whitespace-pre-wrap', className)}>
            <span aria-hidden className="select-none">
              {mark}
            </span>
            <span className="min-w-0 break-words">
              {spoken !== '' && <span className="sr-only">{spoken}: </span>}
              {text}
            </span>
          </div>
        );
      })}
    </section>
  );
}
