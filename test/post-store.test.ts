import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PostStore } from '../src/facebook/post-store';
import { PostCandidate } from '../src/facebook/types';

const group = { key: '123456789', isNumeric: true, url: 'https://www.facebook.com/groups/123456789/' };

function candidate(partial: Partial<PostCandidate>): PostCandidate {
  return { postId: '1', groupId: null, authorName: null, content: null, postUrl: null, postedAt: null, imageUrls: [], source: 'dom', ...partial };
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
