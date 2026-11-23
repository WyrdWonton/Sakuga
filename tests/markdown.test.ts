/**
 * Safe markdown renderer tests. Offline, pure strings, no DOM.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  esc,
  isSafeUrl,
  renderMarkdown,
  sanitizeHtml
} from '../ui/markdown';

test('renderer strips script tags and event handlers from input', () => {
  const evil = [
    '# Title',
    '',
    '<script src="https://evil.example/x.js"></script>',
    '<img src=x onerror="alert(1)">',
    '<a href="javascript:alert(1)">click</a>',
    'plain <b>text</b> & stuff'
  ].join('\n');
  const html = renderMarkdown(evil);
  assert.ok(!/<script/i.test(html), 'no live <script> tags');
  assert.ok(
    !/<[a-z][a-z0-9]*\s[^>]*\son\w+\s*=/i.test(html),
    'no event-handler attributes in tags'
  );
  assert.ok(!/href="javascript:/i.test(html), 'no javascript: hrefs');
  assert.ok(html.includes('<h1>Title</h1>'), 'headings still render');
  assert.ok(
    html.includes('&lt;script'),
    'raw html survives only as escaped text'
  );
});

test('sanitizeHtml strips script tags, handlers and dangerous URLs', () => {
  const out = sanitizeHtml(
    '<p onclick="go()">hi</p><script>alert(1)</script><img src=x onerror=alert(1)>' +
      '<a href="javascript:alert(1)">a</a><a href="data:text/html,xx">b</a><p>ok</p>'
  );
  assert.ok(!/onclick/i.test(out));
  assert.ok(!/<script/i.test(out));
  assert.ok(!/onerror/i.test(out));
  assert.ok(!/javascript:/i.test(out));
  assert.ok(!/data:text\/html/i.test(out));
  assert.ok(out.includes('<p>ok</p>'), 'harmless markup survives');
});

test('renders headings, lists, code blocks, tables and links', () => {
  const md = [
    '# Sakuga',
    '',
    'A **bold** and *italic* app with `inline code`.',
    '',
    '## Features',
    '',
    '- Browse',
    '- Library',
    '',
    '1. One',
    '2. Two',
    '',
    '```bash',
    'npm start',
    '```',
    '',
    '| Name | ID |',
    '| ---- | -- |',
    '| One | 1 |',
    '',
    '[Electron](https://www.electronjs.org/)',
    '[bad](javascript:alert(1))',
    '![logo](https://example.com/x.png)'
  ].join('\n');
  const html = renderMarkdown(md);
  assert.ok(html.includes('<h1>Sakuga</h1>'));
  assert.ok(html.includes('<h2>Features</h2>'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<em>italic</em>'));
  assert.ok(html.includes('<code>inline code</code>'));
  assert.ok(html.includes('<li>Browse</li>'));
  assert.ok(html.includes('<li>Two</li>'));
  assert.ok(html.includes('<pre class="md-code"><code>npm start</code></pre>'));
  assert.ok(html.includes('<th>Name</th>'));
  assert.ok(html.includes('<td>1</td>'));
  assert.ok(
    html.includes(
      '<a class="md-link" href="https://www.electronjs.org/" data-url="https://www.electronjs.org/">Electron</a>'
    )
  );
  assert.ok(!/href="javascript:/i.test(html), 'unsafe link is not clickable');
  assert.ok(
    html.includes('<span class="md-img">logo</span>'),
    'image shown as alt text only, never fetched'
  );
});

test('isSafeUrl only allows http(s)', () => {
  assert.ok(isSafeUrl('https://example.com/a?b=1'));
  assert.ok(isSafeUrl('http://example.com'));
  assert.ok(!isSafeUrl('javascript:alert(1)'));
  assert.ok(!isSafeUrl('file:///etc/passwd'));
  assert.ok(!isSafeUrl('not a url'));
});

test('esc escapes markup characters', () => {
  assert.equal(
    esc('<img src=x onerror=alert(1)> & "q"'),
    '&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot;'
  );
});
