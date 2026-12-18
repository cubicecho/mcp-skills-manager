// Every fixed value someone might tune, as plain data. Nothing here computes, reads the environment or imports.

/** Settings for the HTTP server. */
export interface HttpSettings {
  /** Idle time before an inbound keep-alive connection is closed. `HTTP_KEEP_ALIVE_TIMEOUT_MS` overrides it. */
  keepAliveTimeoutMs: number;
  /** Largest JSON body an upload and /mcp may have, as `express.json` reads it; files are in it as base64. */
  bodyLimit: string;
  /** Largest JSON body the bin's own routes accept, as `express.json` reads it: one skill, its files base64. */
  localBodyLimit: string;
  /** How long the database may take to answer before /healthz says it does not. Docker gives up after 5 s. */
  healthTimeoutMs: number;
}

/** The HTTP server's limits. */
export const HTTP_DEFAULTS: Readonly<HttpSettings> = Object.freeze({
  keepAliveTimeoutMs: 75_000,
  bodyLimit: '25mb',
  localBodyLimit: '512mb',
  healthTimeoutMs: 3000,
});

/** Settings for how the store gathers its writes and announcements. */
export interface StoreSettings {
  /** How long changes are gathered before the store says it changed. */
  changeDebounceMs: number;
  /** How long recorded skill uses are gathered before they are written. */
  usageFlushMs: number;
}

/** The store's timings. */
export const STORE_DEFAULTS: Readonly<StoreSettings> = Object.freeze({ changeDebounceMs: 300, usageFlushMs: 500 });

/** Settings for a whole-server backup. */
export interface BackupSettings {
  /** Largest body the backup routes accept, as `express.raw` reads it: a whole server as one .zip. */
  bodyLimit: string;
  /** Most bytes the entries of an uploaded backup may unpack to, all together. */
  maxUnpackedBytes: number;
  /** Most entries an uploaded backup may hold. */
  maxEntries: number;
}

/** The backup's limits. */
export const BACKUP_DEFAULTS: Readonly<BackupSettings> = Object.freeze({
  bodyLimit: '512mb',
  maxUnpackedBytes: 2_147_483_648,
  maxEntries: 100_000,
});

/** Settings for /graphql. The limits on operations are the server kit's `OPERATION_LIMIT_DEFAULTS`. */
export interface GraphQLSettings {
  /** Largest JSON body, as `express.json` reads it. A skill's whole body is one. Files are uploaded over /api. */
  bodyLimit: string;
}

/** The limits on /graphql's body. */
export const GRAPHQL_DEFAULTS: Readonly<GraphQLSettings> = Object.freeze({ bodyLimit: '5mb' });

/** Settings for the git commands that fetch a linked skill. */
export interface GitSettings {
  /** How long one git command may run. */
  timeoutMs: number;
  /** Most output one git command may write before it is cut off. */
  maxBufferBytes: number;
  /** How much of git's stderr is kept for an error's detail, in characters. */
  stderrTailLength: number;
}

/** The git commands' limits. */
export const GIT_DEFAULTS: Readonly<GitSettings> = Object.freeze({
  timeoutMs: 60_000,
  maxBufferBytes: 16_777_216,
  stderrTailLength: 600,
});

/** Settings for the 2025-era MCP sessions /mcp keeps while `httpLiveUpdates` is on, and always on the local daemon. */
export interface LiveSessionSettings {
  /** How long a resource update waits for a session's GET stream to open before it is dropped, in ms. */
  streamWaitMs: number;
  /** How long a session with no request in flight and no GET stream stays open, in ms. */
  idleTimeoutMs: number;
}

export const LIVE_SESSION_DEFAULTS: Readonly<LiveSessionSettings> = Object.freeze({
  streamWaitMs: 5000,
  idleTimeoutMs: 1_800_000,
});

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

/** How Postgres is waited for and retried. */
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

/** How many earlier versions a skill keeps. */
export const SKILL_VERSION_DEFAULTS: Readonly<SkillVersionSettings> = Object.freeze({ keptPerSkill: 100 });

/** Settings for signing in. */
export interface SignInSettings {
  /** How long after the start anyone may pair a provider while there are no accounts. */
  setupWindowMinutes: number;
  /** Sign-in attempts allowed per address inside one window. */
  maxAttempts: number;
  /** How long an attempt counts. */
  windowMinutes: number;
  /** Shortest `BETTER_AUTH_SECRET`. */
  minSecretLength: number;
  /** Fewest different characters in it. */
  minSecretVariety: number;
  /** Random bytes in the secret a local server makes for itself. */
  localSecretBytes: number;
}

/** The limits on signing in and on the secret. */
export const SIGN_IN_DEFAULTS: Readonly<SignInSettings> = Object.freeze({
  setupWindowMinutes: 15,
  maxAttempts: 10,
  windowMinutes: 15,
  minSecretLength: 32,
  minSecretVariety: 8,
  localSecretBytes: 32,
});

/** Settings for the export and import commands' calls to a running server. */
export interface TransferSettings {
  /** How long one call may take, its body included, before the server counts as not answering. */
  requestTimeoutMs: number;
}

/** The commands' limits. */
export const TRANSFER_DEFAULTS: Readonly<TransferSettings> = Object.freeze({ requestTimeoutMs: 600_000 });

/** Settings for the redirects of a sign-in. */
export interface RedirectSettings {
  /** Redirects allowed per address inside one window. Each writes a row, and may ask the provider something. */
  maxAttempts: number;
  /** How long one counts. */
  windowMinutes: number;
}

/** The throttle on a sign-in's redirects. */
export const REDIRECT_DEFAULTS: Readonly<RedirectSettings> = Object.freeze({ maxAttempts: 60, windowMinutes: 5 });

/** Settings for the OIDC provider the environment names. */
export interface OidcSettings {
  /** What its button says. `OIDC_NAME` overrides it. */
  name: string;
}

/** The OIDC provider's button, when the environment names none. */
export const OIDC_DEFAULTS: Readonly<OidcSettings> = Object.freeze({ name: 'SSO' });

/** Settings for API keys. */
export interface ApiKeySettings {
  /** Random characters in a key, after its prefix. */
  length: number;
  /** How long the key the skills command makes for itself lives, should it not get to delete it. */
  commandKeyMinutes: number;
}

/** How keys are made. */
export const API_KEY_DEFAULTS: Readonly<ApiKeySettings> = Object.freeze({ length: 64, commandKeyMinutes: 60 });

/** Settings for streams that end with the credential that opened them. */
export interface CredentialWatchSettings {
  /** How often the credentials of open streams are checked against the database. */
  intervalMs: number;
}

/** How often open streams' credentials are checked. */
export const CREDENTIAL_WATCH_DEFAULTS: Readonly<CredentialWatchSettings> = Object.freeze({ intervalMs: 5000 });

/** Settings for the automatic export to `SKILLS_EXPORT_DIR`. */
export interface AutoExportSettings {
  /** How long changes are gathered before they are written, in ms. */
  debounceMs: number;
  /**
   * How often the folder is brought up to date anyway, in ms: other servers' changes reach this one no other way, and
   * a server that does not write it tries to take over.
   */
  pollMs: number;
  /** The wait before the first retry after a failed export, in ms. */
  firstRetryMs: number;
  /** The longest wait between two retries, in ms. */
  maxRetryMs: number;
  /** How much the wait grows after each failed attempt. */
  retryBackoffFactor: number;
}

export const AUTO_EXPORT_DEFAULTS: Readonly<AutoExportSettings> = Object.freeze({
  debounceMs: 2000,
  pollMs: 30_000,
  firstRetryMs: 5000,
  maxRetryMs: 300_000,
  retryBackoffFactor: 2,
});

/** The environment variables the server reads. */
export const EnvVar = {
  DataDir: 'DATA_DIR',
  Port: 'PORT',
  /** The bearer token of versions before sign-in. Ignored. */
  OldToken: 'MCP_SKILLS_TOKEN',
  SecureLocalNet: 'SECURE_LOCAL_NET',
  KeepAliveTimeoutMs: 'HTTP_KEEP_ALIVE_TIMEOUT_MS',
  DatabaseUrl: 'DATABASE_URL',
  DbConnectTimeoutMs: 'DB_CONNECT_TIMEOUT_MS',
  SkillsExportDir: 'SKILLS_EXPORT_DIR',
  XdgDataHome: 'XDG_DATA_HOME',
  GitSshCommand: 'GIT_SSH_COMMAND',
  AuthSecret: 'BETTER_AUTH_SECRET',
  AppUrl: 'APP_URL',
  TrustProxy: 'TRUST_PROXY',
  OidcIssuer: 'OIDC_ISSUER',
  OidcClientId: 'OIDC_CLIENT_ID',
  OidcClientSecret: 'OIDC_CLIENT_SECRET',
  OidcClientAuth: 'OIDC_CLIENT_AUTH',
  OidcName: 'OIDC_NAME',
  PublicLocalNet: 'I_KNOW_SECURE_LOCAL_NET_IS_PUBLIC',
} as const;
