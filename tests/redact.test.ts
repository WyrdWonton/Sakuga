/**
 * Redaction tests — one test per spec rule, plus combined.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRedact, redactValue } from '../core/log/redact';

const ID_A = 'ab'.repeat(16); // fake 32-hex client id
const HEX_B = 'cd'.repeat(16);
const HEX_C = 'ef'.repeat(16);
const LONG_TOKEN = 'A'.repeat(48);

test('rule 1: exact client id from settings is scrubbed', () => {
  const r = makeRedact({ malClientId: ID_A });
  assert.ok(!r(`sent id=${ID_A} to mal`).includes(ID_A));
  assert.ok(r(`Authorization Bearer ${ID_A}`).includes('[REDACTED]'));
});

test('rule 2: 32-hex id next to a client label is scrubbed', () => {
  const r = makeRedact();
  const a = r(`X-MAL-CLIENT-ID: ${HEX_B}`);
  const b = r(`client: "${HEX_C}"`);
  const c = r(`client=${HEX_B} in query`);
  assert.ok(!a.includes(HEX_B), 'colon form');
  assert.ok(!b.includes(HEX_C), 'quoted form');
  assert.ok(!c.includes(HEX_B), 'equals form');
});

test('rule 3: authorization/cookie/set-cookie header values are scrubbed', () => {
  const r = makeRedact();
  const a = r('request with Authorization: Bearer abc.def.ghi');
  assert.ok(!a.includes('abc.def.ghi'));
  const b = r('Cookie: session=xyz123; theme=dark');
  assert.ok(!b.includes('xyz123'));
  const c = r('Set-Cookie: mal_session=zzz9; Path=/');
  assert.ok(!c.includes('zzz9'));
});

test('rule 4: sensitive query-string values are masked', () => {
  const r = makeRedact();
  const a = r('GET /search?key=abc123&page=2');
  assert.ok(a.includes('key=***') && !a.includes('abc123'));
  const b = r('https://x.example/?token=tok_1&safe=1&API_KEY=K2');
  assert.ok(b.includes('token=***') && !b.includes('tok_1'));
  assert.ok(!b.includes('=K2'), 'API_KEY value masked');
  const c = r('a?signature=sig99&x=1');
  assert.ok(c.includes('signature=***') && !c.includes('sig99'));
  assert.ok(r('q=one&password=hunter2').includes('password=***'));
});

test('rule 5: long base64/hex-looking tokens are scrubbed', () => {
  const r = makeRedact();
  const out = r(`blob ${LONG_TOKEN} end`);
  assert.ok(!out.includes(LONG_TOKEN));
  assert.ok(out.includes('[REDACTED]'));
});

test('rule 6: home dir replaced only when the flag is set', () => {
  const r = makeRedact({ homeDir: '/home/alice' });
  assert.equal(
    r('db at /home/alice/.config/Sakuga/sakuga.sqlite'),
    'db at ~/.config/Sakuga/sakuga.sqlite'
  );
  assert.equal(
    makeRedact()('db at /home/alice/.config'),
    'db at /home/alice/.config'
  );
});

test('combined: several secrets in one message are all redacted', () => {
  const r = makeRedact({ malClientId: ID_A, homeDir: '/home/alice' });
  const msg =
    `GET https://anilist.example/anime?access_token=${'Q'.repeat(44)}&q=blade ` +
    `from /home/alice/logs with id=${ID_A}, client: ${HEX_B}`;
  const out = r(msg);
  assert.ok(!out.includes('Q'.repeat(44)));
  assert.ok(!out.includes(ID_A));
  assert.ok(!out.includes(HEX_B));
  assert.ok(!out.includes('/home/alice'));
  assert.ok(out.includes('~/.config') || out.includes('~'), 'home dir is ~');
});

test('redactValue walks nested field objects', () => {
  const r = makeRedact();
  const out = redactValue({
    url: 'https://x.example/?token=secret1',
    resp: 'Set-Cookie: mal=abc99; Path=/',
    n: 3,
    ok: true,
    nested: { list: ['Authorization: Bearer tok.1.2'] }
  }, r) as Record<string, unknown>;
  const s = JSON.stringify(out);
  assert.ok(s.includes('token=***'));
  assert.ok(!s.includes('abc99'));
  assert.ok(!s.includes('tok.1.2'));
  assert.equal((out as { n: number }).n, 3);
  assert.equal((out as { ok: boolean }).ok, true);
});
