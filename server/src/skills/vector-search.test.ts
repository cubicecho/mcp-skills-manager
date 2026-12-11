import type { Skill } from '@mcp-skills/shared';
import { describe, expect, it } from 'vitest';
import type { Embedder, EmbedKind } from './embedder.ts';
import { HashEmbedder } from './embedder.ts';
import { namesSomething } from './identifiers.ts';
import { SkillSearchIndex } from './search-index.ts';
import { piecesOf, VectorStore } from './vector-store.ts';

function skill(name: string, description: string, body: string): Skill {
  return {
    id: '01980000-0000-7000-8000-000000000000',
    name,
    description,
    body,
    frontmatter: {},
    format: 'dir',
    global: true,
    readOnly: false,
    path: `${name}/SKILL.md`,
    updatedAt: '2026-01-01T00:00:00.000Z',
    version: 1,
    files: [],
    tags: [],
  };
}

const DEPLOY = skill('deploy-runbook', 'Steps to ship a build.', '# Deploy\n\nBuild the image, migrate, restart.');
const NOTES = skill('release-notes', 'Draft release notes.', '# Release notes\n\nGroup commits by type.');

/** Counts what it is asked to embed, so a test can see the cache at work. */
class CountingEmbedder implements Embedder {
  readonly name = 'counting';
  readonly dim: number;
  calls = 0;
  texts = 0;
  private readonly inner = new HashEmbedder();
  constructor() {
    this.dim = this.inner.dim;
  }
  embed(texts: string[], kind: EmbedKind): Promise<Float32Array[]> {
    this.calls += 1;
    // Passages only: each search embeds its query too.
    this.texts += kind === 'document' ? texts.length : 0;
    return this.inner.embed(texts);
  }
}

describe('piecesOf', () => {
  it('keeps a short text whole and cuts a long one at blank lines', () => {
    expect(piecesOf('  one  ')).toEqual(['one']);
    expect(piecesOf('')).toEqual([]);
    const long = `${'a'.repeat(1000)}\n\n${'b'.repeat(1000)}`;
    expect(piecesOf(long)).toEqual(['a'.repeat(1000), 'b'.repeat(1000)]);
  });

  it('cuts a paragraph longer than a piece', () => {
    expect(piecesOf('c'.repeat(3200)).map((piece) => piece.length)).toEqual([1500, 1500, 200]);
  });
});

describe('namesSomething', () => {
  it('spots names and leaves prose alone', () => {
    expect(namesSomething('how do I use useAppForm')).toBe(true);
    expect(namesSomething('pass --dry-run')).toBe(true);
    expect(namesSomething('edit src/cli.ts')).toBe(true);
    expect(namesSomething('keep it up-to-date, e.g. weekly')).toBe(false);
  });
});

describe('SkillSearchIndex with vectors', () => {
  it('ranks by cosine in dense mode and finds a skill BM25 does too in hybrid mode', async () => {
    const vectors = new VectorStore(new HashEmbedder());
    const index = new SkillSearchIndex({ getSkills: () => [DEPLOY, NOTES], vectors });
    const options = { tags: [], limit: 5, minCosine: 0.1 };
    const dense = await index.search([DEPLOY, NOTES], { ...options, query: 'migrate restart', mode: 'dense' });
    expect(dense[0]?.skill.name).toBe('deploy-runbook');
    const hybrid = await index.search([DEPLOY, NOTES], { ...options, query: 'release notes', mode: 'hybrid' });
    expect(hybrid[0]?.skill.name).toBe('release-notes');
  });

  it('drops a passage found only by its vector under the floor', async () => {
    const vectors = new VectorStore(new HashEmbedder());
    const index = new SkillSearchIndex({ getSkills: () => [DEPLOY, NOTES], vectors });
    const hits = await index.search([DEPLOY, NOTES], {
      query: 'carbonara recipe',
      tags: [],
      limit: 5,
      mode: 'dense',
      minCosine: 0.99,
    });
    expect(hits).toEqual([]);
  });

  it('is lexical whatever the mode asked when there is no vector store', async () => {
    const index = new SkillSearchIndex({ getSkills: () => [DEPLOY, NOTES] });
    const hits = await index.search([DEPLOY, NOTES], { query: 'migrate', tags: [], limit: 5, mode: 'dense' });
    expect(hits.map((hit) => hit.skill.name)).toEqual(['deploy-runbook']);
  });

  it('embeds again only the pieces a changed skill changed', async () => {
    const embedder = new CountingEmbedder();
    const vectors = new VectorStore(embedder);
    let skills = [DEPLOY, NOTES];
    const index = new SkillSearchIndex({ getSkills: () => skills, vectors });
    await index.search(skills, { query: 'deploy', tags: [], limit: 5 });
    const first = embedder.texts;
    skills = [
      { ...DEPLOY, body: '# Deploy\n\nBuild the image, migrate, restart.\n\n# Verify\n\nCheck /healthz.' },
      NOTES,
    ];
    await index.search(skills, { query: 'deploy', tags: [], limit: 5 });
    // The new section only: the metadata and the unchanged section come from the cache.
    expect(embedder.texts - first).toBe(1);
  });
});
