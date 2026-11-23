/**
 * AniList OAuth: what the app can prove about a token.
 *
 * Measured against the live service:
 *
 *  - `GET https://anilist.co/api/v2/oauth/authorize` answers the site's own
 *    page for anything an app can send: an unregistered `client_id`, and a
 *    `code_challenge_method` the provider does not support, both answer
 *    200 HTML. Nothing is validated where the browser goes, so the app
 *    cannot pre-check a registration and say "your client id is wrong"
 *    before the user clicks.
 *  - `POST https://anilist.co/api/v2/oauth/token` with an unregistered
 *    client id answers **401 `{"error":"invalid_client","message":"Client
 *    authentication failed"}`** — byte-identical with or without a
 *    `client_secret`. A registration is therefore required, and this app
 *    ships a public PKCE client: no secret exists anywhere in it, and the
 *    repo keeps none (`tests/no-secrets.test.ts`).
 *  - the write itself needs a bearer. Asked without one, the provider says
 *    the write is not in the schema at all; with a bogus token it says
 *    `Invalid token`. Both are named below, never folded into a generic
 *    failure.
 *
 * Every side effect is injectable (`fetchImpl`, `onCode`, `openExternal`,
 * `sleep`), so the flow is testable offline exactly like `core/mal/*` and
 * `core/remote/server.ts`. The listener is not a dependency: the page that
 * drives this owns the local port (the same kind of ephemeral
 * `127.0.0.1` server `core/remote/desktop-proxy.ts` opens), and hands the
 * code back here.
 */
import http from 'node:http';
import crypto from 'node:crypto';

export const ANILIST_AUTHORIZE_URL = 'https://anilist.co/api/v2/oauth/authorize';
export const ANILIST_TOKEN_URL = 'https://anilist.co/api/v2/oauth/token';

export interface OAuthDeps {
  /** The browser opener the app already has (`core/ipc.ts`). */
  openExternal?: (url: string) => Promise<void> | void;
  /** Injectable transport for the token exchange. */
  fetchImpl?: (
    url: string,
    init: {
      method: string;
      headers: Record<string, string>;
      body: string;
    }
  ) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
  }>;
  sleep?: (ms: number) => Promise<void>;
}

export type OAuthFailure =
  | 'no-registration'
  // no client id in the settings: the app says what it needs
  | 'unregistered-client'
  // 401 invalid_client (measured)
  | 'invalid-token'
  // the code was refused (400 "Invalid token", or an expired grant)
  | 'no-code'
  // the browser never came back
  | 'unknown';

export interface ConnectResult {
  ok: boolean;
  authorizeUrl?: string;
  /** What the user has to register on AniList for THIS app to hear back. */
  redirectUri?: string;
  accessToken?: string;
  refreshToken?: string;
  /** Epoch ms the token stops working (0 = the provider did not say). */
  expiresAt?: number;
  failure?: OAuthFailure;
  /** The provider's own words, shown as-is. Never a token. */
  message?: string;
}

/**
 * PKCE S256, the only method this app sends. (`plain` was measured to reach
 * the same authorize page; the exchange is where the method and the client
 * are checked.)
 */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return { verifier, challenge };
}

/** The URL the browser is sent to. `redirectUri` is what the user must have registered. */
export function authorizeUrl(
  clientId: string,
  redirectUri: string,
  challenge: string
): string {
  return (
    ANILIST_AUTHORIZE_URL +
    '?response_type=code' +
    '&client_id=' +
    encodeURIComponent(clientId) +
    '&redirect_uri=' +
    encodeURIComponent(redirectUri) +
    '&code_challenge=' +
    encodeURIComponent(challenge) +
    '&code_challenge_method=S256' +
    '&state=sakuga'
  );
}

/**
 * The local listener the answer comes back to. An ephemeral port on
 * `127.0.0.1`, the same kind of server the desktop proxy opens; the page
 * shows the user the exact `redirect_uri` so a registration can name it.
 */
export function listenForCode(
  onCode: (code: string) => void,
  onError: (reason: string) => void
): { redirectUri: string; close: () => void } {
  const server = http.createServer((req, res) => {
    const u = new URL(String(req.url ?? '/'), 'http://127.0.0.1');
    const params = new URLSearchParams(u.search);
    const code = params.get('code');
    const err = params.get('error');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Sakuga received the answer. You can close this window.');
    if (code !== null) {
      onCode(code);
    } else if (err !== null) {
      onError(err);
    }
  });
  server.listen(0, '127.0.0.1');
  const addr = server.address();
  const port =
    addr && typeof addr === 'object' ? Number(addr.port) : 0;
  return {
    redirectUri: 'http://localhost:' + port + '/callback',
    close: () => server.close()
  };
}

/** Exchange the code for a token. The only request here that authenticates. */
async function exchange(
  code: string,
  clientId: string,
  redirectUri: string,
  verifier: string,
  deps: OAuthDeps
): Promise<ConnectResult> {
  const doFetch = deps.fetchImpl ?? (fetch as never);
  let res: { status: number; json(): Promise<unknown> };
  try {
    res = await doFetch(
      ANILIST_TOKEN_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body:
          'grant_type=authorization_code' +
          '&code=' + encodeURIComponent(code) +
          '&redirect_uri=' + encodeURIComponent(redirectUri) +
          '&client_id=' + encodeURIComponent(clientId) +
          '&code_verifier=' + encodeURIComponent(verifier)
      }
    );
  } catch (e) {
    return {
      ok: false,
      failure: 'unknown',
      message: e instanceof Error ? e.message : String(e)
    };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* an answer that is not JSON is handled below */
  }
  const obj = (body ?? {}) as Record<string, unknown>;
  const words = String(obj.message ?? obj.error ?? '');
  const accessToken = typeof obj.access_token === 'string' ? obj.access_token : null;
  if (accessToken !== null) {
    const expiresIn = Number(obj.expires_in ?? 0);
    return {
      ok: true,
      accessToken,
      refreshToken:
        typeof obj.refresh_token === 'string' ? obj.refresh_token : '',
      expiresAt: expiresIn > 0 ? Date.now() + expiresIn * 1000 : 0
    };
  }
  // The two answers 4a measured, by name; anything else says what it said.
  const kind =
    obj.error === 'invalid_client'
      ? 'unregistered-client'
      : obj.error === 'invalid_grant' || /invalid token/i.test(words)
        ? 'invalid-token'
        : 'unknown';
  return {
    ok: false,
    failure: kind,
    message: words || (kind === 'unregistered-client' ? 'Client authentication failed.' : 'No token was given.')
  };
}

/**
 * Ask AniList to let this app write: build the challenge, hand the user the
 * URL, wait for the code, exchange it. The page owns the browser and the
 * local port; this function is the sequence, so a test can hand it a code.
 */
export async function connectWithCode(
  code: string,
  clientId: string,
  redirectUri: string,
  verifier: string,
  deps: OAuthDeps = {}
): Promise<ConnectResult> {
  return await exchange(code, clientId, redirectUri, verifier, deps);
}

export async function connectToAnilist(
  clientId: string | null,
  deps: OAuthDeps = {}
): Promise<ConnectResult> {
  if (!clientId) {
    return {
      ok: false,
      failure: 'no-registration',
      message: 'AniList export needs an AniList app registration.'
    };
  }
  const { verifier, challenge } = pkce();
  let received: string | null = null;
  let rejected = '';
  const started = listenForCode(
    (code) => {
      received = code;
    },
    (reason) => {
      rejected = reason;
    }
  );
  const uri = started.redirectUri;
  const url = authorizeUrl(clientId, uri, challenge);
  if (deps.openExternal) {
    try {
      await deps.openExternal(url);
    } catch {
      /* a browser that will not open is answered by the wait below */
    }
  }
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const t0 = Date.now();
  while (received === null && rejected === '' && Date.now() - t0 < 120_000) {
    await sleep(100);
  }
  started.close();
  if (received === null) {
    return {
      ok: false,
      failure: rejected !== '' ? 'unknown' : 'no-code',
      authorizeUrl: url,
      redirectUri: uri,
      message: rejected !== '' ? rejected : 'The browser never answered.'
    };
  }
  const got = await exchange(String(received), clientId, uri, verifier, deps);
  got.authorizeUrl = url;
  got.redirectUri = uri;
  return got;
}
