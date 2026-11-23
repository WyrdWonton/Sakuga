/**
 * Step 1e: strict-mode sandbox decision helpers (core/embed-strict.ts).
 * Pure logic + module state round-trip. No electron, no network.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  STRICT_CSP,
  getCurrentEmbed,
  isStrictEffective,
  markHeaderApplied,
  sameOrigin,
  setCurrentEmbed,
  wasHeaderApplied,
  wantsStrictCsp,
  type CurrentEmbed
} from '../core/embed-strict';

const EMBED: CurrentEmbed = {
  url: 'https://player.example.com/embed/abc?x=1',
  serverKey: 'src1::vidstreaming'
};

test('STRICT_CSP is the design sandbox set (no popups/top-nav/modals/downloads)', () => {
  assert.equal(
    STRICT_CSP,
    'sandbox allow-scripts allow-same-origin allow-forms allow-presentation'
  );
  for (const banned of [
    'allow-popups',
    'allow-top-navigation',
    'allow-modals',
    'allow-downloads'
  ]) {
    assert.ok(!STRICT_CSP.includes(banned));
  }
});

test('sameOrigin: origin equality, invalid URLs are false', () => {
  assert.equal(sameOrigin('https://a.com/x', 'https://a.com/y'), true);
  assert.equal(sameOrigin('https://a.com/x', 'https://b.com/x'), false);
  assert.equal(sameOrigin('https://a.com/x', 'http://a.com/x'), false);
  assert.equal(sameOrigin('not a url', 'https://a.com/x'), false);
  assert.equal(sameOrigin('not a url', 'also bad'), false);
});

test('wantsStrictCsp: only the embed sub-frame document of the current embed', () => {
  const doc = {
    url: 'https://player.example.com/embed/abc?x=1',
    resourceType: 'document',
    isMainFrame: false
  };
  assert.equal(wantsStrictCsp(doc, EMBED, true), true);
  // Same origin but a different path still matches (document-level rule).
  assert.equal(
    wantsStrictCsp({ ...doc, url: 'https://player.example.com/other' }, EMBED, true),
    true
  );
  // Not strict, no embed, main frame, non-document, other origin: all no.
  assert.equal(wantsStrictCsp(doc, EMBED, false), false);
  assert.equal(wantsStrictCsp(doc, null, true), false);
  assert.equal(
    wantsStrictCsp({ ...doc, isMainFrame: true }, EMBED, true),
    false
  );
  assert.equal(
    wantsStrictCsp({ ...doc, resourceType: 'stylesheet' }, EMBED, true),
    false
  );
  assert.equal(
    wantsStrictCsp(
      { ...doc, url: 'https://ads.example.com/x' },
      EMBED,
      true
    ),
    false
  );
});

test('isStrictEffective: effective level must be strict', () => {
  const exempt = new Set<string>();
  // App setting standard + no per-server choice -> not strict.
  assert.equal(isStrictEffective(EMBED, 'standard', null, exempt), false);
  // App setting strict -> strict.
  assert.equal(isStrictEffective(EMBED, 'strict', null, exempt), true);
  // Per-server choice wins over the setting.
  assert.equal(isStrictEffective(EMBED, 'standard', 'strict', exempt), true);
  assert.equal(isStrictEffective(EMBED, 'strict', 'standard', exempt), false);
  assert.equal(isStrictEffective(EMBED, 'strict', 'off', exempt), false);
  // Host exemption always wins with 'off'.
  assert.equal(
    isStrictEffective(EMBED, 'strict', 'strict', new Set(['player.example.com'])),
    false
  );
  // No embed -> never strict.
  assert.equal(isStrictEffective(null, 'strict', null, exempt), false);
  // Bogus inputs fall back safely (never throw).
  assert.equal(isStrictEffective(EMBED, 'bogus', 'bogus', exempt), false);
});

test('current embed state round-trip and header flag reset', () => {
  setCurrentEmbed(null);
  assert.equal(getCurrentEmbed(), null);
  assert.equal(wasHeaderApplied(), false);

  setCurrentEmbed(EMBED);
  assert.deepEqual(getCurrentEmbed(), EMBED);
  assert.equal(wasHeaderApplied(), false);
  markHeaderApplied();
  assert.equal(wasHeaderApplied(), true);
  // Re-setting the embed resets the flag (a new document is loading).
  setCurrentEmbed({ url: 'https://other.example.com/e', serverKey: 's::x' });
  assert.equal(wasHeaderApplied(), false);
  setCurrentEmbed(null);
  assert.equal(getCurrentEmbed(), null);
});
