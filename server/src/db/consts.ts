/** The first Postgres with `uuidv7()`, which ids default to. Boot refuses an older one. */
export const MIN_POSTGRES_MAJOR = 18;
/** The Postgres the compose file deploys, CI runs and the bin's PGlite is. Boot warns on a newer one. */
export const TESTED_POSTGRES_MAJOR = 18;
