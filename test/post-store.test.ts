import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PostStore } from '../src/facebook/post-store';
import { PostCandidate } from '../src/facebook/types';

const group = { key: '123456789', isNumeric: true, url: 'https://www.facebook.com/groups/123456789/' };

function candidate(partial: Partial<PostCandidate>): PostCandidate {
  return { postId: '1', groupId: null, authorName: null, content: null, postUrl: null, postedAt: null, imageUrls: [], isShare: false, hasLink: false, source: 'dom', ...partial };
}

test('deduplicates and merges JSON over DOM', () => {
  const store = new PostStore(group);
  assert.equal(store.add(candidate({ content: 'truncated…', authorName: 'A' })), 'added');
  assert.equal(store.add(candidate({ content: 'again' })), 'duplicate');
  assert.equal(
    store.add(candidate({ source: 'json', content: 'full text', postedAt: '2026-10-07T10:30:00+07:00', imageUrls: ['https://scontent.x.fbcdn.net/a.jpg'] })),
    'merged',
  );
  assert.equal(store.size, 1);
  assert.deepEqual(store.toPosts(10), [
    {
      post_id: '123456789_1',
      group_id: '123456789',
      author_name: 'A',
      content: 'full text',
      post_url: null,
      posted_at: '2026-10-07T10:30:00+07:00',
      image_urls: ['https://scontent.x.fbcdn.net/a.jpg'],
    },
  ]);
});

test('drops posts that belong to another group and respects the limit', () => {
  const store = new PostStore(group);
  assert.equal(store.add(candidate({ postId: '2', postUrl: 'https://www.facebook.com/groups/999/posts/2/' })), 'foreign');
  assert.equal(store.add(candidate({ postId: '3', groupId: '999', source: 'json' })), 'foreign');
  for (let i = 10; i < 15; i++) store.add(candidate({ postId: String(i) }));
  assert.equal(store.toPosts(3).length, 3);
  assert.equal(store.foreign, 2);
});

test('slug groups accept numeric URLs until the numeric ID is known', () => {
  const store = new PostStore({ key: 'me.va.be', isNumeric: false, url: 'https://www.facebook.com/groups/me.va.be/' });
  assert.equal(store.add(candidate({ postId: '5', postUrl: 'https://www.facebook.com/groups/42/posts/5/' })), 'added');
  store.setNumericGroupId('42');
  assert.equal(store.add(candidate({ postId: '6', postUrl: 'https://www.facebook.com/groups/43/posts/6/' })), 'foreign');
  assert.equal(store.toPosts(10)[0].post_id, '42_5');
});

test('skips re-shared posts, whichever source reports the share', () => {
  const store = new PostStore(group);
  store.add(candidate({ postId: '1', content: 'bài thường' }));
  store.add(candidate({ postId: '2', content: 'bài share', source: 'json', isShare: true }));
  // The share flag arrives from a later duplicate of the same post.
  store.add(candidate({ postId: '3', content: 'cũng là share', source: 'json' }));
  store.add(candidate({ postId: '3', source: 'json', isShare: true }));
  assert.deepEqual(store.toPosts(10).map((p) => p.post_id), ['123456789_1']);
  assert.equal(store.skipped('shared'), 2);
  assert.equal(store.size, 1);
  assert.equal(store.seen, 3);
});

test('skips posts with links in the text, in link entities or in anchors', () => {
  const store = new PostStore(group);
  store.add(candidate({ postId: '1', content: 'Pass xe đẩy, inbox em nhé' }));
  store.add(candidate({ postId: '2', content: 'Xem tại https://shopee.vn/abc' }));
  store.add(candidate({ postId: '3', content: 'Xem tại shopee.vn/abc' }));
  store.add(candidate({ postId: '4', content: 'Có link nhưng không nằm trong chữ', hasLink: true, source: 'json' }));
  store.add(candidate({ postId: '5', content: 'Bài DOM có anchor ra ngoài', hasLink: true }));
  assert.deepEqual(store.toPosts(10).map((p) => p.post_id), ['123456789_1']);
  assert.equal(store.skipped('link'), 4);
});

test('a link only the JSON text reveals removes a post first seen from truncated DOM text', () => {
  const store = new PostStore(group);
  store.add(candidate({ postId: '1', content: 'Pass lại… Xem thêm' }));
  assert.equal(store.size, 1);
  store.add(candidate({ postId: '1', source: 'json', content: 'Pass lại, chi tiết tại bit.ly/xyz' }));
  assert.equal(store.size, 0);
});

test('keeps the first of several posts with the same text', () => {
  const store = new PostStore(group);
  store.add(candidate({ postId: '1', content: 'Pass địu 290k, có ship COD!' }));
  store.add(candidate({ postId: '2', content: '  pass địu 290k có ship cod ' }));
  store.add(candidate({ postId: '3', content: 'Pass địu 290k có ship cod 😀' }));
  store.add(candidate({ postId: '4', content: 'Pass địu 300k có ship cod' }));
  // Photo-only posts have no text to compare, so they all stay.
  store.add(candidate({ postId: '5', content: null }));
  store.add(candidate({ postId: '6', content: '   ' }));
  assert.deepEqual(store.toPosts(10).map((p) => p.post_id), ['123456789_1', '123456789_4', '123456789_5', '123456789_6']);
  assert.equal(store.skipped('duplicate_content'), 2);
});

test('size and the post limit count only posts that are returned', () => {
  const store = new PostStore(group);
  for (let i = 1; i <= 4; i++) store.add(candidate({ postId: String(i), content: `share ${i}`, isShare: true, source: 'json' }));
  for (let i = 10; i < 13; i++) store.add(candidate({ postId: String(i), content: `bài khác nhau số ${i}` }));
  assert.equal(store.size, 3);
  assert.equal(store.toPosts(2).length, 2);
});
