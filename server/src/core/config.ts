// What the environment says about signing in, checked. Read at call time, so a test sees its own environment.
import { randomBytes } from 'node:crypto';
import { ClientAuthMethod, type PinnedProvider } from '@cubicecho/better-auth-oidc-pairing';
import { EnvVar, OIDC_DEFAULTS, SIGN_IN_DEFAULTS } from './defaults.ts';

/** Values that count as "on", in lower case. */
const TRUTHY: readonly string[] = ['1', 'true', 'yes', 'on'];
/** The `TRUST_PROXY` that trusts no hop. */
const TRUST_PROXY_OFF = 'false';
/** A number of hops. */
const HOP_COUNT = /^\d+$/;
/** Secrets this repository has published, so as good as none. */
const PUBLISHED_SECRETS: readonly string[] = ['change-me-to-a-long-random-string'];

/**
 * Reads a variable. One set to nothing counts as unset, as compose passes every optional one.
 *
 * @param name - The variable.
 * @param env - The environment.
 * @returns Its value, trimmed, or undefined.
 */
function read(name: string, env: NodeJS.ProcessEnv): string | undefined {
  return env[name]?.trim() || undefined;
}

/**
 * Tells whether a flag is on.
 *
 * @param name - The variable.
 * @param env - The environment.
 * @returns True for 1, true, yes and on, in any case.
 */
function isOn(name: string, env: NodeJS.ProcessEnv): boolean {
  return TRUTHY.includes((read(name, env) ?? '').toLowerCase());
}

/**
 * Tells whether the network is trusted: whoever opens the web app is signed in, and /mcp is open.
 *
 * @param [env] - The environment.
 * @returns `SECURE_LOCAL_NET` as a flag.
 */
export function isSecureLocalNet(env: NodeJS.ProcessEnv = process.env): boolean {
  return isOn(EnvVar.SecureLocalNet, env);
}

/**
 * Tells whether whoever runs the server has said a trusted network at a public address is meant.
 *
 * @param [env] - The environment.
 * @returns `I_KNOW_SECURE_LOCAL_NET_IS_PUBLIC` as a flag.
 */
export function isPublicLocalNetMeant(env: NodeJS.ProcessEnv = process.env): boolean {
  return isOn(EnvVar.PublicLocalNet, env);
}

/**
 * Reads where people reach the server. A sign-in lands there, and its requests come from there.
 *
 * @param port - The port it listens on.
 * @param [env] - The environment.
 * @returns `APP_URL`'s origin, or localhost on the port.
 * @throws Error when `APP_URL` is no http(s) origin.
 */
export function appUrl(port: number, env: NodeJS.ProcessEnv = process.env): string {
  const given = read(EnvVar.AppUrl, env);
  if (given === undefined) {
    return `http://localhost:${port}`;
  }
  const url = URL.canParse(given) ? new URL(given) : null;
  const isOrigin = url !== null && /^https?:$/.test(url.protocol) && url.pathname === '/' && url.search === '';
  if (isOrigin === false) {
    throw new Error(`${EnvVar.AppUrl} must be an http(s) address with no path, such as https://skills.example.com.`);
  }
  return url.origin;
}

/**
 * Says why a secret must not sign sessions.
 *
 * @param secret - `BETTER_AUTH_SECRET` as set.
 * @returns The reason, as the end of a sentence, or undefined when it may.
 */
export function describeWeakSecret(secret: string | undefined): string | undefined {
  if (!secret) {
    return 'is not set';
  }
  if (PUBLISHED_SECRETS.includes(secret)) {
    return 'is a published example';
  }
  if (secret.length < SIGN_IN_DEFAULTS.minSecretLength) {
    return `is shorter than ${SIGN_IN_DEFAULTS.minSecretLength} characters`;
  }
  const isRepetitive = new Set(secret).size < SIGN_IN_DEFAULTS.minSecretVariety;
  return isRepetitive ? 'repeats a few characters' : undefined;
}

/**
 * Reads what signs sessions.
 *
 * @param [env] - The environment.
 * @returns `BETTER_AUTH_SECRET`.
 * @throws Error, not quoting it, when it is missing or weak.
 */
export function authSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = read(EnvVar.AuthSecret, env);
  const weakness = describeWeakSecret(secret);
  const isUnusable = secret === undefined || weakness !== undefined;
  if (isUnusable) {
    throw new Error(
      `${EnvVar.AuthSecret} ${weakness}. Set a random value and keep it: generate one with \`openssl rand -hex 32\`.`,
    );
  }
  return secret;
}

/** A secret made for one run, and whether the caller may say so. */
export interface SecretChoice {
  /** What signs sessions. */
  secret: string;
  /** Whether `secret` was made here, because the environment has none worth using. */
  isEphemeral: boolean;
}

/**
 * Reads the signing secret for a server that lets its network in without a credential, making one for this run
 * when the environment has none worth using.
 *
 * @param [env] - The environment.
 * @returns The secret, and whether it was made here.
 *
 * @remarks
 * On an open server a new secret only ends browser sessions, which sign in again on their own; API keys are
 * hashed by better-auth itself and survive it. The made secret never touches disk, so a run leaves nothing behind.
 */
export function authSecretOrEphemeral(env: NodeJS.ProcessEnv = process.env): SecretChoice {
  const secret = read(EnvVar.AuthSecret, env);
  const isUsable = describeWeakSecret(secret) === undefined;
  if (secret !== undefined && isUsable) {
    return { secret, isEphemeral: false };
  }
  return { secret: randomBytes(SIGN_IN_DEFAULTS.localSecretBytes).toString('hex'), isEphemeral: true };
}

/** How a client identifies itself to the provider, by the name `OIDC_CLIENT_AUTH` gives it. */
const CLIENT_AUTH = new Map<string, ClientAuthMethod>(
  Object.values(ClientAuthMethod).map((method) => [method, method]),
);

/**
 * Reads the OIDC provider the environment names.
 *
 * @param [env] - The environment.
 * @returns It, or null when there is none.
 * @throws Error for half a provider, which would leave the sign-in page without its button and no clue why.
 */
export function oidcProvider(env: NodeJS.ProcessEnv = process.env): PinnedProvider | null {
  const issuer = read(EnvVar.OidcIssuer, env);
  const clientId = read(EnvVar.OidcClientId, env);
  const clientSecret = read(EnvVar.OidcClientSecret, env);
  const clientAuth = read(EnvVar.OidcClientAuth, env) ?? ClientAuthMethod.Basic;
  if (!issuer && !clientId && !clientSecret) {
    return null;
  }
  if (!issuer || !clientId || !clientSecret) {
    throw new Error(
      `${EnvVar.OidcIssuer}, ${EnvVar.OidcClientId} and ${EnvVar.OidcClientSecret} go together: set all three.`,
    );
  }
  if (URL.canParse(issuer) === false) {
    throw new Error(`${EnvVar.OidcIssuer} is not a URL.`);
  }
  const method = CLIENT_AUTH.get(clientAuth);
  if (method === undefined) {
    throw new Error(`${EnvVar.OidcClientAuth} must be one of ${[...CLIENT_AUTH.keys()].join(', ')}.`);
  }
  return { issuer, clientId, clientSecret, clientAuth: method, name: read(EnvVar.OidcName, env) ?? OIDC_DEFAULTS.name };
}

/**
 * Reads which hops in front of the server may say who a client is.
 *
 * @param [env] - The environment.
 * @returns Express's `trust proxy`: false unless `TRUST_PROXY` gives a hop count or addresses.
 */
export function trustProxy(env: NodeJS.ProcessEnv = process.env): false | number | string {
  const raw = read(EnvVar.TrustProxy, env) ?? TRUST_PROXY_OFF;
  if (raw === TRUST_PROXY_OFF) {
    return false;
  }
  if (raw === 'true') {
    throw new Error(
      `${EnvVar.TrustProxy}=true would let any client choose its own address. Give the number of proxies.`,
    );
  }
  return HOP_COUNT.test(raw) ? Number(raw) : raw;
}
