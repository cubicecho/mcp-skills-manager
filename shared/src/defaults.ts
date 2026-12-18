// Every limit the schemas enforce and every page size a client asks for, as plain data. Nothing here computes or imports.

/** How long the strings the schemas accept may be, in characters. */
export interface LengthSettings {
  /** A workspace's display name. */
  workspaceName: number;
  /** A path inside a skill's folder. */
  skillRelPath: number;
  /** A git repo URL a skill is linked to. */
  repoUrl: number;
  /** A git ref (branch, tag or commit) a skill is linked to. */
  gitRef: number;
  /** The folder inside the repo a skill is linked to. */
  sourcePath: number;
}

/** The length limits this build ships with. */
export const LENGTH_DEFAULTS: Readonly<LengthSettings> = Object.freeze({
  workspaceName: 100,
  skillRelPath: 255,
  repoUrl: 2048,
  gitRef: 255,
  sourcePath: 1024,
});

/** How many rows of each list the web app asks for at a time. The server prices a page by its rows' fields. */
export interface PageSettings {
  /** Skills per page, in rows. */
  skills: number;
  /** A skill's versions per page, in rows. */
  versions: number;
  /** Workspaces per page, in rows. */
  workspaces: number;
  /** Workspace memberships per page, in rows. */
  memberships: number;
}

/** The page sizes the web app asks for. */
export const PAGE_DEFAULTS: Readonly<PageSettings> = Object.freeze({
  skills: 100,
  versions: 100,
  workspaces: 100,
  memberships: 500,
});

/** Settings for a skill's supporting files. */
export interface SkillFileSettings {
  /** Most files one skill may hold when it is uploaded or fetched from a git source. */
  maxPerSkill: number;
}

/** The limits on a skill's files. */
export const SKILL_FILE_DEFAULTS: Readonly<SkillFileSettings> = Object.freeze({ maxPerSkill: 500 });

/** Settings for where the server listens. */
export interface ListenSettings {
  /** The port the server listens on when neither the settings nor `PORT` names one. */
  port: number;
}

/** Where the server listens. */
export const LISTEN_DEFAULTS: Readonly<ListenSettings> = Object.freeze({ port: 3000 });

/** Bounds on an API key. */
export interface ApiKeyRequestSettings {
  /** Most characters in a key's name. */
  nameLength: number;
  /** Longest lifetime it may be given, in days. */
  maxExpiresInDays: number;
}

/** The bounds a new key's request is checked against. */
export const API_KEY_REQUEST_DEFAULTS: Readonly<ApiKeyRequestSettings> = Object.freeze({
  nameLength: 100,
  maxExpiresInDays: 365,
});
