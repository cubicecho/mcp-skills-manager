// Checks a benchmark's questions against a folder of exported skills: each must name a skill, a file and a heading that
// exist, as the search index splits them. Merges question files into one. Run from the repo root:
//   node server/src/bench/check-questions.ts --skills <dir> --unrelated <file.json> --out <file.json> <questions.json>...
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { parseDocument } from '../config/skill-content.ts';
import { readSkillsFolder } from '../config/skill-dir.ts';
import { parseMarkdown } from '../skills/markdown.ts';
import { splitSections } from '../skills/sections.ts';

interface Question {
  id: string;
  kind: string;
  query: string;
  skill: string;
  path?: string;
  heading?: string;
}

const { values, positionals } = parseArgs({
  options: { skills: { type: 'string' }, unrelated: { type: 'string' }, out: { type: 'string' } },
  allowPositionals: true,
});
if (values.skills === undefined || values.out === undefined || values.unrelated === undefined) {
  throw new Error('Usage: check-questions.ts --skills <dir> --unrelated <file> --out <file> <questions.json>...');
}

// Per skill, per path, the headings of its sections.
const headings = new Map<string, Map<string, string[]>>();
for (const { bundle } of (await readSkillsFolder(values.skills)).found) {
  const files = new Map<string, string[]>();
  files.set(
    '',
    splitSections(parseDocument(bundle.document).body).map((s) => s.heading),
  );
  for (const file of bundle.files) {
    const text = file.content.toString('utf8');
    files.set(
      file.path,
      /\.(md|markdown|mdx)$/i.test(file.path) ? splitSections(parseMarkdown(text).body).map((s) => s.heading) : [''],
    );
  }
  headings.set(bundle.name, files);
}

const kept: Question[] = [];
for (const file of positionals) {
  const { questions } = JSON.parse(await readFile(file, 'utf8')) as { questions: Question[] };
  for (const q of questions) {
    const files = headings.get(q.skill);
    const sections = files?.get(q.path ?? '');
    const problem =
      files === undefined
        ? `no skill "${q.skill}"`
        : sections === undefined
          ? `no file "${q.path}" in ${q.skill}`
          : q.heading !== undefined && sections.includes(q.heading) === false
            ? `no heading "${q.heading}" in ${q.skill}/${q.path || 'SKILL.md'}`
            : undefined;
    if (problem === undefined) {
      kept.push(q);
    } else {
      console.error(`dropped ${q.id}: ${problem}`);
    }
  }
}
const unrelated = JSON.parse(await readFile(values.unrelated, 'utf8')) as string[];
await writeFile(values.out, JSON.stringify({ questions: kept, unrelated }, null, 2));
const byKind = new Map<string, number>();
for (const q of kept) {
  byKind.set(q.kind, (byKind.get(q.kind) ?? 0) + 1);
}
console.error(
  `kept ${kept.length}: ${[...byKind].map(([kind, n]) => `${kind} ${n}`).join(', ')}; ${unrelated.length} unrelated`,
);
