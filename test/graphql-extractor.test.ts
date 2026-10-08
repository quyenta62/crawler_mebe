import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { extractGroupIdFromHtml, extractStoriesFromText, parseJsonPayload } from '../src/facebook/graphql-extractor';

const fixture = readFileSync(path.join(__dirname, 'fixtures', 'graphql-feed.ndjson'), 'utf8');

test('parses newline-delimited payloads and the for(;;) prefix', () => {
  assert.equal(parseJsonPayload(fixture).length, 3);
  assert.deepEqual(parseJsonPayload('for (;;);{"a":1}'), [{ a: 1 }]);
  assert.deepEqual(parseJsonPayload('not json'), []);
});

test('extracts stories with nested comet_sections and skips shared stories', () => {
  const stories = extractStoriesFromText(fixture);
  const ids = [...new Set(stories.map((s) => s.postId))];
  assert.deepEqual(ids, ['987654321', '987654322', '987654300']);

  const first = stories.find((s) => s.postId === '987654321' && s.content);
  assert.equal(first?.authorName, 'Nguyen Van A');
  assert.equal(first?.content, 'Pass lại xe đẩy cho bé, còn rất mới');
  assert.equal(first?.postUrl, 'https://www.facebook.com/groups/123456789/posts/987654321/');
  assert.equal(first?.groupId, '123456789');
  assert.equal(new Date(first?.postedAt ?? '').getTime(), 1791343800 * 1000);

  // Album: medium size, deduplicated across branches; the author avatar is not a post image.
  assert.deepEqual(first?.imageUrls, [
    'https://scontent.fhan2-1.fna.fbcdn.net/v/t39/p1_443.jpg?oh=abc&oe=6720',
    'https://scontent.fhan2-1.fna.fbcdn.net/v/t39/p2_443.jpg?oh=abc&oe=6720',
  ]);

  const second = stories.find((s) => s.postId === '987654322');
  // Single photo uses photo_image; the shared story's photo is excluded.
  assert.deepEqual(second?.imageUrls, ['https://scontent.fhan2-1.fna.fbcdn.net/v/t39/p9_526.jpg?oh=abc&oe=6720']);
  assert.equal(second?.authorName, 'Tran Thi B');
  // The comment's message and the shared story's message must not leak into the post.
  assert.equal(second?.content, null);

  // Featured ("highlight") posts have no creation_time; comment IDs in feedback are ignored.
  const featured = stories.find((s) => s.postId === '987654300');
  assert.equal(featured?.content, 'Nội quy nhóm');
  assert.equal(featured?.postedAt, null);
  assert.equal(featured?.postUrl, 'https://www.facebook.com/groups/123456789/permalink/987654300/');
  assert.deepEqual(featured?.imageUrls, []);
});

test('finds the numeric group ID in HTML', () => {
  assert.equal(extractGroupIdFromHtml('<meta property="al:android:url" content="fb://group/123456789">'), '123456789');
  assert.equal(extractGroupIdFromHtml('{"groupID":"42"}'), '42');
  assert.equal(extractGroupIdFromHtml('<html></html>'), null);
});

test('caps images per post and ignores non-CDN URLs', () => {
  const nodes = Array.from({ length: 15 }, (_, i) => ({ media: { id: `m${i}`, image: { uri: `https://scontent.x.fbcdn.net/${i}.jpg` } } }));
  const story = { __typename: 'Story', post_id: '1', attachments: [{ styles: { attachment: { all_subattachments: { nodes } } } }] };
  const evil = { __typename: 'Story', post_id: '2', attachments: [{ media: { id: 'e', photo_image: { uri: 'https://evil.example/x.jpg' } } }] };
  const [a, b] = extractStoriesFromText(JSON.stringify({ a: story, b: evil }));
  assert.equal(a.imageUrls.length, 10);
  assert.deepEqual(b.imageUrls, []);
});
