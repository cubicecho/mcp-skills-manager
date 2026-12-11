// Turns text into vectors for semantic search. Ported from mcp-ragdown's embedder (src/indexing/embedder.ts), which
// measured the model choice; see its README, "Choosing an embedder".
import { createHash } from 'node:crypto';
import { availableParallelism } from 'node:os';

/** What a text is, for a model trained to embed questions and passages differently. */
export type EmbedKind = 'query' | 'document';

/** Turns texts into unit-length vectors, one per text, so a dot product is their cosine similarity. */
export interface Embedder {
  /** Names the model and its settings; vectors of two names are not comparable. */
  readonly name: string;
  /** The length of every vector. */
  readonly dim: number;
  /**
   * Embeds texts.
   *
   * @param texts - The texts, in any order.
   * @param kind - Whether they are queries or passages.
   * @returns One unit vector per text, in the order given.
   */
  embed(texts: string[], kind: EmbedKind): Promise<Float32Array[]>;
}

/** One local ONNX model, and everything that differs between models. */
export interface LocalModel {
  /** Recorded with each vector, so changing a model's weights or pooling means changing this. */
  name: string;
  /** The Hugging Face repo, which must carry ONNX weights transformers.js can load. */
  repo: string;
  dtype: 'q8' | 'fp32';
  /** How the token vectors become one vector; the wrong one costs more accuracy than the model gains. */
  pooling: 'cls' | 'mean';
  /** The retrieval instruction the model was trained with; empty for a symmetric model. */
  queryPrefix: string;
  /** What the model wants in front of a passage; usually nothing. */
  docPrefix: string;
}

/**
 * The local models: ragdown's default, and the one it measured as more accurate for about 25 times the query
 * latency.
 */
export const LOCAL_MODELS = {
  'granite-small': {
    name: 'granite-embedding-small-english-r2-q8',
    repo: 'onnx-community/granite-embedding-small-english-r2-ONNX',
    dtype: 'q8',
    pooling: 'cls',
    queryPrefix: '',
    docPrefix: '',
  },
  embeddinggemma: {
    name: 'embeddinggemma-300m-q8',
    repo: 'onnx-community/embeddinggemma-300m-ONNX',
    dtype: 'q8',
    pooling: 'mean',
    queryPrefix: 'task: search result | query: ',
    docPrefix: 'title: none | text: ',
  },
} as const satisfies Record<string, LocalModel>;

/** The name of a local model. */
export type LocalModelName = keyof typeof LOCAL_MODELS;

/** Texts in one forward pass of a local model. */
const LOCAL_BATCH = 16;

// transformers.js types its pipeline as a union over every task; this is the one shape used here.
type FeatureExtractor = (
  texts: string[],
  options: { pooling: 'cls' | 'mean'; normalize: boolean },
) => Promise<{ data: Float32Array }>;

/** A sentence-transformers model on ONNX Runtime, through transformers.js, in this process. */
export class LocalEmbedder implements Embedder {
  readonly name: string;
  readonly dim: number;
  private readonly model: LocalModel;
  private readonly extract: FeatureExtractor;

  private constructor(model: LocalModel, extract: FeatureExtractor, dim: number) {
    this.model = model;
    this.name = model.name;
    this.extract = extract;
    this.dim = dim;
  }

  /**
   * Loads a model, downloading it into the cache folder the first time.
   *
   * @param model - The model.
   * @param cacheDir - Where the weights are kept.
   * @param [threads] - ONNX Runtime threads; 0 takes half the logical cores, which ragdown measured as faster than all.
   * @returns The embedder.
   */
  static async load(model: LocalModel, cacheDir: string, threads = 0): Promise<LocalEmbedder> {
    // Imported here, so a server that never turns semantic search on never loads ONNX Runtime.
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = cacheDir;
    const extract = (await pipeline('feature-extraction', model.repo, {
      dtype: model.dtype,
      session_options: {
        intraOpNumThreads: threads || Math.max(1, Math.floor(availableParallelism() / 2)),
        interOpNumThreads: 1,
      },
    })) as unknown as FeatureExtractor;
    // Asked rather than configured: a wrong dimension would only show as wrong results.
    const probe = await extract([''], { pooling: model.pooling, normalize: true });
    return new LocalEmbedder(model, extract, probe.data.length);
  }

  async embed(texts: string[], kind: EmbedKind): Promise<Float32Array[]> {
    const prefix = kind === 'query' ? this.model.queryPrefix : this.model.docPrefix;
    const inputs = texts.map((text) => prefix + text);
    // A batch is padded to its longest text, so batching in order of length keeps the padding near zero.
    const order = inputs.map((_, i) => i).sort((a, b) => (inputs[a]?.length ?? 0) - (inputs[b]?.length ?? 0));
    const out = new Array<Float32Array>(inputs.length);
    for (let i = 0; i < order.length; i += LOCAL_BATCH) {
      const indices = order.slice(i, i + LOCAL_BATCH);
      const tensor = await this.extract(
        indices.map((index) => inputs[index] ?? ''),
        { pooling: this.model.pooling, normalize: true },
      );
      indices.forEach((index, row) => {
        out[index] = tensor.data.slice(row * this.dim, (row + 1) * this.dim);
      });
    }
    return out;
  }
}

/** The Model2Vec static models: a vector per token, averaged. No network runs, so no ONNX Runtime. */
export const STATIC_MODELS = {
  'potion-base-8M': 'minishlab/potion-base-8M',
  'potion-retrieval-32M': 'minishlab/potion-retrieval-32M',
  'blink-8M': 'minishlab/blink-8M',
} as const;

/** The name of a static model. */
export type StaticModelName = keyof typeof STATIC_MODELS;

/** Tokens a static model averages at most, as Model2Vec's `encode` does by default. */
const STATIC_MAX_TOKENS = 512;

/** The bytes before a safetensors file's JSON header: its length, as a little-endian u64. */
const SAFETENSORS_PREFIX = 8;

/**
 * A Model2Vec static model (`model.safetensors` + `tokenizer.json`), in plain JS: the text's WordPiece tokens, unknown
 * ones dropped, each looked up in one matrix and averaged, then scaled to unit length, as `StaticModel.encode` does.
 */
export class StaticEmbedder implements Embedder {
  readonly name: string;
  readonly dim: number;
  private readonly matrix: Float32Array;
  private readonly encode: (text: string) => number[];

  private constructor(name: string, matrix: Float32Array, dim: number, encode: (text: string) => number[]) {
    this.name = name;
    this.matrix = matrix;
    this.dim = dim;
    this.encode = encode;
  }

  /**
   * Loads a model, downloading its three files into the cache folder the first time.
   *
   * @param name - The model.
   * @param cacheDir - Where the files are kept, one folder per model.
   * @returns The embedder.
   */
  static async load(name: StaticModelName, cacheDir: string): Promise<StaticEmbedder> {
    const { mkdir, readFile, writeFile } = await import('node:fs/promises');
    const path = await import('node:path');
    const dir = path.join(cacheDir, name);
    await mkdir(dir, { recursive: true });
    const fileOf = async (file: string): Promise<Buffer> => {
      const local = path.join(dir, file);
      const cached = await readFile(local).catch(() => undefined);
      if (cached !== undefined) {
        return cached;
      }
      const response = await fetch(`https://huggingface.co/${STATIC_MODELS[name]}/resolve/main/${file}`);
      if (response.ok === false) {
        throw new Error(`Downloading ${file} of ${name}: HTTP ${response.status}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      await writeFile(local, bytes);
      return bytes;
    };
    const weights = await fileOf('model.safetensors');
    const headerLength = Number(weights.readBigUInt64LE(0));
    const header = JSON.parse(
      weights.toString('utf8', SAFETENSORS_PREFIX, SAFETENSORS_PREFIX + headerLength),
    ) as Record<string, { dtype: string; shape: number[]; data_offsets: [number, number] }>;
    const tensor = header.embeddings;
    if (tensor === undefined || tensor.dtype !== 'F32' || tensor.shape.length !== 2) {
      throw new Error(`${name}: expected one F32 matrix named "embeddings"`);
    }
    const start = SAFETENSORS_PREFIX + headerLength + tensor.data_offsets[0];
    // Copied out, so the matrix is aligned whatever the header's length.
    const matrix = new Float32Array(
      weights.buffer.slice(
        weights.byteOffset + start,
        weights.byteOffset + start + (tensor.data_offsets[1] - tensor.data_offsets[0]),
      ),
    );
    const dim = tensor.shape[1] ?? 0;
    if (matrix.length !== (tensor.shape[0] ?? 0) * dim) {
      throw new Error(`${name}: the matrix does not match its shape`);
    }
    const { Tokenizer } = await import('@huggingface/tokenizers');
    const tokenizerJson = JSON.parse((await fileOf('tokenizer.json')).toString('utf8')) as {
      model: { unk_token?: string; vocab: Record<string, number> };
    };
    const tokenizer = new Tokenizer(tokenizerJson, {});
    const unk =
      tokenizerJson.model.unk_token === undefined
        ? undefined
        : tokenizerJson.model.vocab[tokenizerJson.model.unk_token];
    const encode = (text: string) =>
      tokenizer
        .encode(text, { add_special_tokens: false })
        .ids.filter((id: number) => id !== unk)
        .slice(0, STATIC_MAX_TOKENS);
    return new StaticEmbedder(name, matrix, dim, encode);
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((text) => {
      const vector = new Float32Array(this.dim);
      const ids = this.encode(text);
      for (const id of ids) {
        const row = id * this.dim;
        for (let i = 0; i < this.dim; i++) {
          vector[i] = (vector[i] ?? 0) + (this.matrix[row + i] ?? 0);
        }
      }
      // Averaging before scaling changes nothing once the vector is unit length, so the sum is scaled directly.
      return normalize(vector);
    });
  }
}

/** The length of a {@link HashEmbedder}'s vectors. */
const HASH_DIM = 256;

/**
 * Feature hashing of lower-cased words: no model, no network, the same every run. For tests; its "similarity" is word
 * overlap, not meaning.
 */
export class HashEmbedder implements Embedder {
  readonly name = `hash-${HASH_DIM}`;
  readonly dim = HASH_DIM;

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((text) => {
      const vector = new Float32Array(this.dim);
      for (const token of text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []) {
        const digest = createHash('sha1').update(token).digest();
        const bucket = digest.readUInt32LE(0) % this.dim;
        vector[bucket] = (vector[bucket] ?? 0) + ((digest[4] ?? 0) & 1 ? 1 : -1);
      }
      return normalize(vector);
    });
  }
}

/**
 * Scales a vector to unit length, in place.
 *
 * @param vector - The vector.
 * @returns The same vector; all zeros stays all zeros.
 */
export function normalize(vector: Float32Array): Float32Array {
  let norm = 0;
  for (const v of vector) {
    norm += v * v;
  }
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < vector.length; i++) {
      vector[i] = (vector[i] ?? 0) / norm;
    }
  }
  return vector;
}

/**
 * The cosine similarity of two unit vectors.
 *
 * @param a - One vector.
 * @param b - Another of the same length.
 * @returns Their dot product.
 */
export function cosine(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return sum;
}
