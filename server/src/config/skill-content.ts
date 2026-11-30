// A skill's document (SKILL.md, or the flat `.md`) as the columns a skill row holds, and back.
import type { Skill, SkillFormat, SkillFrontmatter, SkillSource } from '@mcp-skills/shared';
import { HttpStatus, isReadOnlyFlag, normalizeTags, skillSourceSchema, slugSchema } from '@mcp-skills/shared';
import { HttpError } from '../errors.ts';
import { localFlags, parseMarkdown, serializeMarkdown } from '../skills/markdown.ts';
import type { TreeEntry } from './skill-tree.ts';

/** What a version of a skill holds besides its files. */
export interface SkillDocument {
  description: string;
  /** The Markdown under the frontmatter. */
  body: string;
  tags: string[];
  /** Frontmatter keys no column holds, in their order. */
  frontmatter: SkillFrontmatter;
}

/** Settings of a skill that are this server's, not the content's. */
export interface SkillFlags {
  /** Whether the root /mcp endpoint serves it. */
  global: boolean;
  /** Whether agents are barred from changing it. */
  readOnly: boolean;
  /** The git folder it is linked to; undefined when it is not. */
  source: SkillSource | undefined;
}

/** What a version of a skill holds. */
export interface SkillContent extends SkillDocument {
  format: SkillFormat;
  entries: TreeEntry[];
}

/** A document taken apart. */
export interface ParsedDocument extends SkillDocument, SkillFlags {
  /** The name it declares; undefined when it declares none, or no slug. */
  name: string | undefined;
  /** Frontmatter keys whose value is not kept as written, being of a type or form the key does not take. */
  mistyped: string[];
}

/** A skill as the store holds it in memory. */
export interface StoredSkill extends Skill {
  id: string;
}

/** Frontmatter keys a column holds. */
const COLUMN_KEYS = new Set(['name', 'description', 'tags', 'global', 'readonly', 'source']);

/** Spellings of `readonly` that mean it is off. */
const READONLY_OFF = new Set(['', 'false', 'no', 'off']);

/**
 * Tells whether a frontmatter value holds a number JSON cannot: `.nan` or `.inf`, which would be stored as null.
 *
 * @param value - The value.
 * @returns True when it does, at any depth.
 */
function hasNonFinite(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isFinite(value) === false;
  }
  return typeof value === 'object' && value !== null && Object.values(value).some(hasNonFinite);
}

/**
 * Names the frontmatter keys whose value is right for its type and still not kept as written.
 *
 * @param frontmatter - The frontmatter.
 * @param source - The link read from it.
 * @returns The keys, one inside the link as `source.<key>`.
 */
function unkeptKeys(frontmatter: SkillFrontmatter, source: SkillSource | undefined): string[] {
  const { name, readonly } = frontmatter;
  const isNameLost = name !== undefined && slugSchema.safeParse(name).success === false;
  const isReadonlyLost =
    typeof readonly === 'string' &&
    isReadOnlyFlag(readonly) === false &&
    READONLY_OFF.has(readonly.trim().toLowerCase()) === false;
  const isSyncTimeLost = source?.syncedAt !== undefined && Number.isNaN(Date.parse(source.syncedAt));
  const linkKeys = source === undefined ? [] : Object.keys(Object(frontmatter.source));
  const lostLinkKeys = linkKeys.filter((key) => key in skillSourceSchema.shape === false);
  const nonFinite = Object.keys(frontmatter).filter((key) => hasNonFinite(frontmatter[key]));
  return [
    ...(isNameLost ? ['name'] : []),
    ...(isReadonlyLost ? ['readonly'] : []),
    ...(isSyncTimeLost ? ['source.syncedAt'] : []),
    ...lostLinkKeys.map((key) => `source.${key}`),
    ...nonFinite,
  ];
}

/**
 * Takes a document apart.
 *
 * @param raw - The document's text.
 * @returns Its parts. A `source` that is no git link stays among the other frontmatter, and links nothing.
 */
export function parseDocument(raw: string): ParsedDocument {
  const { frontmatter, body, mistyped } = parseMarkdown(raw);
  const source = skillSourceSchema.safeParse(frontmatter.source).data;
  const rest = Object.entries(frontmatter).filter(([key]) => {
    const isBrokenLink = key === 'source' && source === undefined;
    return COLUMN_KEYS.has(key) === false || isBrokenLink;
  });
  return {
    mistyped: [...mistyped, ...unkeptKeys(frontmatter, source)],
    name: slugSchema.safeParse(frontmatter.name).data,
    description: frontmatter.description ?? '',
    body,
    tags: normalizeTags(frontmatter.tags),
    frontmatter: Object.fromEntries(rest),
    // Only an explicit `global: false` hides a skill from the root aggregate.
    global: frontmatter.global !== false,
    readOnly: isReadOnlyFlag(frontmatter.readonly),
    source,
  };
}

/**
 * Puts a skill's whole frontmatter together.
 *
 * @param name - The skill's name.
 * @param document - Its content.
 * @param flags - Its settings; only those that differ from the default are written.
 * @returns The frontmatter, the keys columns hold first.
 */
export function frontmatterOf(name: string, document: SkillDocument, flags: SkillFlags): SkillFrontmatter {
  const { description, tags, frontmatter } = document;
  const whole: SkillFrontmatter = {
    name,
    ...(description === '' ? {} : { description }),
    ...localFlags(flags),
    ...(tags.length > 0 ? { tags } : {}),
    ...(flags.source === undefined ? {} : { source: flags.source }),
    ...frontmatter,
  };
  return Object.fromEntries(Object.entries(whole).filter(([, value]) => value !== undefined));
}

/**
 * Writes a skill's document.
 *
 * @param name - The skill's name.
 * @param document - Its content.
 * @param flags - Its settings.
 * @returns The text of its SKILL.md, or flat `.md`.
 */
export function writeDocument(name: string, document: SkillDocument, flags: SkillFlags): string {
  return serializeMarkdown(frontmatterOf(name, document, flags), document.body);
}

/**
 * Gives a body the blank space a saved document has around it.
 *
 * @param body - The Markdown as edited.
 * @returns The body as reading the saved document would give it.
 */
export function savedBody(body: string): string {
  // Any key makes a frontmatter block, which is what the body is read after.
  return parseMarkdown(serializeMarkdown({ name: 'x' }, body)).body;
}

/** A NUL as JSON writes it: the one character Postgres text cannot hold. */
const ESCAPED_NUL = '\\u0000';

/**
 * Refuses a document the database cannot hold.
 *
 * @param document - The document.
 * @throws HttpError 400 when a text in it holds a NUL character.
 */
export function requireStorable({ description, body, tags, frontmatter }: SkillDocument): void {
  if (JSON.stringify([description, body, tags, frontmatter]).includes(ESCAPED_NUL)) {
    throw new HttpError(HttpStatus.BadRequest, 'A skill cannot hold a NUL character');
  }
}

/**
 * Tells whether two documents hold the same content, blank space around the body aside.
 *
 * @param a - One document.
 * @param b - The other.
 * @returns True when they do.
 */
export function isSameDocument(a: SkillDocument, b: SkillDocument): boolean {
  const key = ({ description, body, tags, frontmatter }: SkillDocument) =>
    JSON.stringify([description, body.trim(), tags, frontmatter]);
  return key(a) === key(b);
}
