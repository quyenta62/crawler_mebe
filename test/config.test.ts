import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config/config';
import { InvalidInputError } from '../src/facebook/errors';

test('enforces hard limits on CLI overrides', () => {
  assert.equal(loadConfig({ maxPosts: 50 }).maxPosts, 50);
  assert.throws(() => loadConfig({ maxPosts: 0 }), InvalidInputError);
  assert.throws(() => loadConfig({ maxPosts: 1000 }), InvalidInputError);
  assert.throws(() => loadConfig({ maxScrolls: 101 }), InvalidInputError);
});

test('rejects invalid env values', () => {
  const previous = process.env.MAX_SCROLLS;
  process.env.MAX_SCROLLS = '-1';
  try {
    assert.throws(() => loadConfig(), InvalidInputError);
  } finally {
    process.env.MAX_SCROLLS = previous;
  }
});
