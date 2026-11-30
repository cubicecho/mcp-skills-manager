// Every fixed value someone might tune, as plain data. Nothing here computes, reads the environment or imports.

/** Idle time before an inbound keep-alive connection is closed, in ms. `HTTP_KEEP_ALIVE_TIMEOUT_MS` overrides it. */
export const DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 75_000;

/** Largest JSON body /api and /mcp accept, as `express.json` reads it; uploads carry base64 files inline. */
export const BODY_LIMIT = '25mb';

/** How long changes are gathered before the store says it changed, in ms. */
export const CHANGE_DEBOUNCE_MS = 300;

/** How long recorded skill uses are gathered before they are written, in ms. */
export const USAGE_FLUSH_MS = 500;

/** Random bytes in a generated auth token; it is written as twice as many hex characters. */
export const AUTH_TOKEN_BYTES = 32;

/** Largest JSON body the bin's own routes accept, as `express.json` reads it: one skill, its files base64. */
export const LOCAL_BODY_LIMIT = '512mb';

/** Shortest bearer token `setAuthToken` takes, in characters. */
export const MIN_AUTH_TOKEN_LENGTH = 16;

/** How long the database may take to answer before /healthz says it does not, in ms. Docker gives up after 5 s. */
export const HEALTH_TIMEOUT_MS = 3000;

/** Settings for /graphql. The limits on operations are the server kit's `OPERATION_LIMIT_DEFAULTS`. */
export interface GraphQLSettings {
  /** Largest JSON body, as `express.json` reads it. A skill's whole body is one. Files are uploaded over /api. */
  bodyLimit: string;
}

export const GRAPHQL_DEFAULTS: Readonly<GraphQLSettings> = Object.freeze({ bodyLimit: '5mb' });

/** How long `mcp-skills token` waits for a running server to answer, in ms. */
export const TOKEN_REQUEST_TIMEOUT_MS = 5000;

/** How long one git command may run, in ms. */
export const GIT_TIMEOUT_MS = 60_000;

/** Most output one git command may write before it is cut off, in bytes: 16 MiB. */
export const GIT_MAX_BUFFER_BYTES = 16_777_216;

/** How much of git's stderr is kept for an error's detail, in characters. */
export const GIT_STDERR_TAIL_LENGTH = 600;

/** Settings for reaching Postgres. */
export interface DatabaseSettings {
  /** How long boot waits for Postgres before giving up. `DB_CONNECT_TIMEOUT_MS` overrides it. */
  connectTimeoutMs: number;
  /** The wait before the first retry. */
  firstRetryDelayMs: number;
  /** The longest wait between two retries. */
  maxRetryDelayMs: number;
  /** How much the wait grows after each failed attempt. */
  retryBackoffFactor: number;
  /** The wait before looking again at a local database's lock that another process is clearing. */
  lockRetryMs: number;
}

export const DATABASE_DEFAULTS: Readonly<DatabaseSettings> = Object.freeze({
  connectTimeoutMs: 60_000,
  firstRetryDelayMs: 500,
  maxRetryDelayMs: 5000,
  retryBackoffFactor: 2,
  lockRetryMs: 50,
});

/** How a skill's earlier versions are kept. */
export interface SkillVersionSettings {
  /** How many versions before the current one are kept of each skill. */
  keptPerSkill: number;
}

export const SKILL_VERSION_DEFAULTS: Readonly<SkillVersionSettings> = Object.freeze({ keptPerSkill: 100 });

/** The environment variables the server reads. */
export const EnvVar = {
  DataDir: 'DATA_DIR',
  Port: 'PORT',
  Token: 'MCP_SKILLS_TOKEN',
  SecureLocalNet: 'SECURE_LOCAL_NET',
  KeepAliveTimeoutMs: 'HTTP_KEEP_ALIVE_TIMEOUT_MS',
  DatabaseUrl: 'DATABASE_URL',
  DbConnectTimeoutMs: 'DB_CONNECT_TIMEOUT_MS',
  XdgDataHome: 'XDG_DATA_HOME',
  GitSshCommand: 'GIT_SSH_COMMAND',
} as const;
