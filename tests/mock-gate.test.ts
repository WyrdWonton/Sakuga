/**
 * the mock extension is a test fixture. It loads only when
 * SAKUGA_ENABLE_MOCK=1 is set — never otherwise, even if the registry or
 * user overrides say enabled — and it is invisible in normal runs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadExtensions } from '../core/extensions/loader';

const ROOT = path.join(__dirname, '..', 'extensions');

test('without SAKUGA_ENABLE_MOCK the mock never loads and is invisible', () => {
  delete process.env.SAKUGA_ENABLE_MOCK;
  const report = loadExtensions(ROOT, 1000);
  assert.ok(
    !report.loaded.some((e) => e.metadata.id === 'mock'),
    'mock must not load without SAKUGA_ENABLE_MOCK'
  );
  assert.ok(
    !report.registry.some((e) => e.folder === 'mock'),
    'mock must not appear in the report in normal runs'
  );
});

test('with SAKUGA_ENABLE_MOCK=1 the mock loads', () => {
  process.env.SAKUGA_ENABLE_MOCK = '1';
  try {
    const report = loadExtensions(ROOT, 1000);
    assert.ok(
      report.loaded.some((e) => e.metadata.id === 'mock'),
      'mock must load with SAKUGA_ENABLE_MOCK=1'
    );
  } finally {
    delete process.env.SAKUGA_ENABLE_MOCK;
  }
});
