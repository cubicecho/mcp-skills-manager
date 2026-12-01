import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { HttpStatus, MS_PER_SECOND } from '@mcp-skills/shared';

/** Whom a provider signs in. */
export interface ProviderUser {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
}

/** A pending sign-in, by its code. */
interface Grant {
  nonce: string | null;
  challenge: string | null;
  redirectUri: string;
  clientId: string;
}

/** A client of the provider. */
interface RegisteredClient {
  secret: string;
  redirectUris: string[];
}

/** A provider on loopback, for the length of a test. */
export interface TestProvider {
  issuer: string;
  /** Signs in whoever is set here. */
  user: ProviderUser;
  /** Its clients, by id. */
  clients: Map<string, RegisteredClient>;
  /** What a pairing is started with. */
  setupUrl: string;
  /** Tokens it has handed out, none of which may be logged or kept. */
  issued: string[];
  close: () => Promise<void>;
}

/** The key id id tokens are signed under. */
const KEY_ID = 'test';
/** The status of a redirect. */
const FOUND = 302;
/** Random bytes in what it hands out. */
const SECRET_BYTES = 16;
/** Random bytes in a client's id. */
const ID_BYTES = 8;
/** Bits in the key it signs with. */
const KEY_BITS = 2048;
/** How long what it hands out lives, in seconds. */
const LIFETIME_SECONDS = 300;

/**
 * Encodes JSON for a token.
 *
 * @param value - The value.
 * @returns It, base64url.
 */
function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/**
 * Reads a request's body.
 *
 * @param req - The request.
 * @returns The body.
 */
async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString();
}

/**
 * Starts an OpenID Connect provider that approves every sign-in, with dynamic client registration (RFC 7591, 7592).
 *
 * @param [options] - What it starts with.
 * @param [options.port] - Where it listens; any free port when left out.
 * @returns The provider.
 */
export async function startTestProvider({ port: wanted = 0 }: { port?: number } = {}): Promise<TestProvider> {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: KEY_BITS });
  const grants = new Map<string, Grant>();
  const clients = new Map<string, RegisteredClient>();
  const issued: string[] = [];
  const setupToken = randomBytes(SECRET_BYTES).toString('hex');
  const provider = { user: { sub: '1', email: 'ada@example.com', email_verified: true, name: 'Ada' } } as TestProvider;

  const idToken = (clientId: string, nonce: string | null): string => {
    const now = Math.floor(Date.now() / MS_PER_SECOND);
    const claims = { iss: provider.issuer, aud: clientId, iat: now, exp: now + LIFETIME_SECONDS, ...provider.user };
    const unsigned = `${encode({ alg: 'RS256', kid: KEY_ID, typ: 'JWT' })}.${encode({ ...claims, ...(nonce ? { nonce } : {}) })}`;
    return `${unsigned}.${sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}`;
  };

  const answer = (res: ServerResponse, status: number, body?: object): void => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body && JSON.stringify(body));
  };

  const handlers: Record<string, (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void> | void> = {
    '/.well-known/openid-configuration': (_req, res) =>
      answer(res, HttpStatus.Ok, {
        issuer: provider.issuer,
        authorization_endpoint: `${provider.issuer}/authorize`,
        token_endpoint: `${provider.issuer}/token`,
        userinfo_endpoint: `${provider.issuer}/userinfo`,
        jwks_uri: `${provider.issuer}/jwks`,
        registration_endpoint: `${provider.issuer}/register`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        code_challenge_methods_supported: ['S256'],
      }),
    '/jwks': (_req, res) =>
      answer(res, HttpStatus.Ok, {
        keys: [{ ...publicKey.export({ format: 'jwk' }), kid: KEY_ID, alg: 'RS256', use: 'sig' }],
      }),
    '/authorize': (_req, res, url) => {
      const { searchParams } = url;
      const clientId = searchParams.get('client_id') ?? '';
      const redirectUri = searchParams.get('redirect_uri') ?? '';
      const isKnown = clients.get(clientId)?.redirectUris.includes(redirectUri) === true;
      if (isKnown === false) {
        answer(res, HttpStatus.BadRequest, { error: 'invalid_request', redirectUri });
        return;
      }
      const code = randomBytes(SECRET_BYTES).toString('hex');
      const nonce = searchParams.get('nonce');
      grants.set(code, { nonce, challenge: searchParams.get('code_challenge'), redirectUri, clientId });
      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      target.searchParams.set('state', searchParams.get('state') ?? '');
      res.writeHead(FOUND, { Location: target.href });
      res.end();
    },
    '/token': async (req, res) => {
      const form = new URLSearchParams(await readBody(req));
      const basic = Buffer.from(req.headers.authorization?.replace(/^Basic /, '') ?? '', 'base64').toString();
      const [id = '', secret = ''] = basic === '' ? [] : basic.split(':').map(decodeURIComponent);
      const clientId = id || (form.get('client_id') ?? '');
      const grant = grants.get(form.get('code') ?? '');
      grants.delete(form.get('code') ?? '');
      const verifier = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      const isVerified = grant?.challenge === null || grant?.challenge === verifier;
      const isClient = clients.get(clientId)?.secret === (secret || form.get('client_secret'));
      const isGranted = grant?.clientId === clientId && grant.redirectUri === form.get('redirect_uri');
      if (grant === undefined || isVerified === false || isClient === false || isGranted === false) {
        answer(res, HttpStatus.BadRequest, { error: 'invalid_grant' });
        return;
      }
      const accessToken = randomBytes(SECRET_BYTES).toString('hex');
      const signedId = idToken(clientId, grant.nonce);
      issued.push(accessToken, signedId);
      answer(res, HttpStatus.Ok, {
        access_token: accessToken,
        id_token: signedId,
        token_type: 'Bearer',
        expires_in: LIFETIME_SECONDS,
      });
    },
    '/userinfo': (_req, res) => answer(res, HttpStatus.Ok, provider.user),
    '/register': async (req, res) => {
      if (req.headers.authorization !== `Bearer ${setupToken}`) {
        answer(res, HttpStatus.Unauthorized, { error: 'invalid_token' });
        return;
      }
      const request: { redirect_uris: string[] } = JSON.parse(await readBody(req));
      const id = randomBytes(ID_BYTES).toString('hex');
      const secret = randomBytes(SECRET_BYTES).toString('hex');
      const registrationToken = randomBytes(SECRET_BYTES).toString('hex');
      clients.set(id, { secret, redirectUris: request.redirect_uris });
      issued.push(secret, registrationToken);
      answer(res, HttpStatus.Created, {
        ...request,
        client_id: id,
        client_secret: secret,
        registration_access_token: registrationToken,
        registration_client_uri: `${provider.issuer}/register/${id}`,
      });
    },
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', provider.issuer);
    const isDelete = req.method === 'DELETE' && url.pathname.startsWith('/register/');
    if (isDelete) {
      clients.delete(url.pathname.replace('/register/', ''));
      res.writeHead(HttpStatus.NoContent).end();
      return;
    }
    const handler = handlers[url.pathname];
    if (handler === undefined) {
      answer(res, HttpStatus.NotFound, {});
      return;
    }
    void handler(req, res, url);
  });
  await new Promise<void>((resolve) => server.listen(wanted, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const issuer = `http://127.0.0.1:${port}`;
  issued.push(setupToken);
  return Object.assign(provider, {
    issuer,
    clients,
    issued,
    setupUrl: `${issuer}#setup=${setupToken}&name=Test`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  });
}
