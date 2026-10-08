import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseArgs, parseGroupInput } from '../src/cli/args';
import { InvalidInputError } from '../src/facebook/errors';

test('accepts a numeric group ID', () => {
  const ref = parseGroupInput('123456789');
  assert.deepEqual(ref, { key: '123456789', isNumeric: true, url: 'https://www.facebook.com/groups/123456789/' });
});

test('accepts group URLs with numeric ID or slug', () => {
  assert.equal(parseGroupInput('https://www.facebook.com/groups/123456789').key, '123456789');
  assert.equal(parseGroupInput('https://m.facebook.com/groups/123456789/posts/1/?ref=x').key, '123456789');
  const slug = parseGroupInput('facebook.com/groups/me.va.be-hn/');
  assert.equal(slug.key, 'me.va.be-hn');
  assert.equal(slug.isNumeric, false);
});

test('rejects non-Facebook and malformed input', () => {
  assert.throws(() => parseGroupInput('https://evil.com/groups/123456'), InvalidInputError);
  assert.throws(() => parseGroupInput('https://www.facebook.com/profile.php?id=1'), InvalidInputError);
  assert.throws(() => parseGroupInput('abc'), InvalidInputError);
  assert.throws(() => parseGroupInput('https://www.facebook.com/groups/a<b>/'), InvalidInputError);
});

test('parses flags', () => {
  const args = parseArgs(['123456789', '--max-posts', '50', '--max-scrolls', '5', '--headless']);
  assert.equal(args.group?.key, '123456789');
  assert.deepEqual(args.overrides, { maxPosts: 50, maxScrolls: 5, headless: true });
  assert.throws(() => parseArgs(['123456789', '--max-posts']), InvalidInputError);
  assert.throws(() => parseArgs(['123456789', '--max-posts', 'ten']), InvalidInputError);
  assert.throws(() => parseArgs(['123456789', '--nope']), InvalidInputError);
  assert.throws(() => parseArgs([]), InvalidInputError);
  assert.equal(parseArgs(['--help']).help, true);
});
