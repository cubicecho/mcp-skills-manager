// The vectors of a search index's documents, kept in memory and searched by brute force: a catalogue of skills is a
// few thousand passages at most, which one pass over takes a few milliseconds.
import { createHash } from 'node:crypto';
import type { Embedder, EmbedKind } from './embedder.ts';
import { cosine } from './embedder.ts';

/** The most characters of one embedded piece: about 400 tokens of prose, inside every model's window. */
const MAX_PIECE_CHARS = 1500;

/** A blank line, where a long text is cut into pieces. */
const PARAGRAPH_RE = /\n\s*\n/;

/**
 * Cuts a text into pieces of at most {@link MAX_PIECE_CHARS}, at blank lines where it can.
 *
 * @param text - The text.
 * @returns Its pieces, in order; one for a short text, none for an empty one.
 */
export function piecesOf(text: string): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_PIECE_CHARS) {
    return trimmed.length > 0 ? [trimmed] : [];
  }
  const pieces: string[] = [];
  let current = '';
  for (const paragraph of trimmed.split(PARAGRAPH_RE)) {
    for (let at = 0; at < paragraph.length; at += MAX_PIECE_CHARS) {
      const part = paragraph.slice(at, at + MAX_PIECE_CHARS);
      if (current.length > 0 && current.length + part.length + 2 > MAX_PIECE_CHARS) {
        pieces.push(current);
        current = '';
      }
      current = current.length > 0 ? `${current}\n\n${part}` : part;
    }
  }
  if (current.length > 0) {
    pieces.push(current);
  }
  return pieces;
}

/** One document to embed: its id in the search index, a heading line every piece carries, and its text. */
export interface VectorDoc {
  id: number;
  /** Put in front of each piece, so a passage is found by the skill and heading it sits under. */
  breadcrumb: string;
  text: string;
  /** Pieces to embed as they are, each besides `text`'s, when the document is a set of short texts (example requests). */
  pieces?: string[];
}

/**
 * The vectors of a search index's documents: one per piece of each, a document scoring the best of its pieces.
 *
 * @remarks
 * Vectors are kept by a hash of the text they embed, so a skill indexed again embeds only the pieces that changed.
 */
export class VectorStore {
  readonly embedder: Embedder;
  /** Per document id, the vectors of its pieces. */
  private readonly vectors = new Map<number, Float32Array[]>();
  /** Per hash of an embedded text, its vector. */
  private readonly cache = new Map<string, Float32Array>();

  /**
   * Sets the store up empty.
   *
   * @param embedder - What makes the vectors.
   * @param [cached] - Vectors made before, by hash of the text they embed; they must be this embedder's.
   */
  constructor(embedder: Embedder, cached?: Iterable<[string, Float32Array]>) {
    this.embedder = embedder;
    for (const [key, vector] of cached ?? []) {
      this.cache.set(key, vector);
    }
  }

  /**
   * Every vector made so far, to keep for the next start.
   *
   * @returns Pairs of the hash of a text and its vector.
   */
  cached(): Array<[string, Float32Array]> {
    return [...this.cache];
  }

  /** How many pieces were embedded rather than found cached, since the store was made. */
  embeddedCount = 0;

  /**
   * Embeds documents and keeps their vectors.
   *
   * @param docs - The documents; one already held is replaced.
   */
  async add(docs: VectorDoc[]): Promise<void> {
    const inputs = docs.map((doc) => ({
      id: doc.id,
      texts: [...piecesOf(doc.text), ...(doc.pieces ?? [])].map((piece) => `${doc.breadcrumb}\n\n${piece}`),
    }));
    const missing = [...new Set(inputs.flatMap((input) => input.texts))].filter(
      (text) => this.cache.has(keyOf(text)) === false,
    );
    const made = missing.length > 0 ? await this.embedder.embed(missing, 'document') : [];
    this.embeddedCount += made.length;
    missing.forEach((text, i) => {
      const vector = made[i];
      if (vector !== undefined) {
        this.cache.set(keyOf(text), vector);
      }
    });
    for (const input of inputs) {
      const vectors = input.texts.map((text) => this.cache.get(keyOf(text))).filter((v) => v !== undefined);
      this.vectors.set(input.id, vectors);
    }
  }

  /**
   * Forgets documents.
   *
   * @param ids - Their ids; one not held is ignored.
   */
  remove(ids: number[]): void {
    for (const id of ids) {
      this.vectors.delete(id);
    }
  }

  /**
   * Embeds a query.
   *
   * @param query - The free-text query.
   * @param [kind] - What it is; a query unless said.
   * @returns Its vector.
   */
  async embedQuery(query: string, kind: EmbedKind = 'query'): Promise<Float32Array> {
    const [vector] = await this.embedder.embed([query], kind);
    if (vector === undefined) {
      throw new Error('The embedder returned no vector for the query.');
    }
    return vector;
  }

  /**
   * Scores documents against a query vector.
   *
   * @param query - The query's vector.
   * @param accept - Which document ids to score.
   * @returns Per scored document, the cosine of its best piece; a document with no vector is left out.
   */
  score(query: Float32Array, accept: (id: number) => boolean): Map<number, number> {
    const scores = new Map<number, number>();
    for (const [id, vectors] of this.vectors) {
      if (vectors.length === 0 || accept(id) === false) {
        continue;
      }
      let best = Number.NEGATIVE_INFINITY;
      for (const vector of vectors) {
        best = Math.max(best, cosine(query, vector));
      }
      scores.set(id, best);
    }
    return scores;
  }
}

/**
 * The cache key of a text.
 *
 * @param text - The embedded text.
 * @returns Its SHA-1, in hex.
 */
function keyOf(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}
