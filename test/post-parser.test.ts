import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanContent, FacebookPostParser } from '../src/facebook/post-parser';
import { PostSnapshot } from '../src/facebook/types';

const parser = new FacebookPostParser({ groupKeys: ['123456789'], numericGroupId: '123456789' });

function snapshot(partial: Partial<PostSnapshot>): PostSnapshot {
  return { links: [], messageText: null, textBlocks: [], headings: [], timeHints: [], textLength: 100, ...partial };
}

const typical = snapshot({
  links: [
    { href: 'https://www.facebook.com/groups/123456789/user/100001/?__cft__[0]=x', text: 'Nguyen Van A', ariaLabel: null, inHeading: true },
    { href: 'https://www.facebook.com/groups/123456789/posts/987654321/?__cft__[0]=x', text: '2 giờ', ariaLabel: null, inHeading: false },
    // A link inside the text to another post of the same group: must not win.
    { href: 'https://www.facebook.com/groups/123456789/posts/555/', text: 'bài cũ', ariaLabel: null, inHeading: false },
    { href: 'https://www.facebook.com/groups/123456789/posts/987654321/?comment_id=1', text: '3 bình luận', ariaLabel: null, inHeading: false },
  ],
  headings: ['Nguyen Van A'],
  messageText: 'Pass lại xe đẩy cho bé, còn rất mới...\n\n\n\nLiên hệ inbox… Xem thêm',
  textBlocks: ['Nguyen Van A', 'Pass lại xe đẩy cho bé'],
});

test('extracts all fields from a typical post', () => {
  const post = parser.parse(typical);
  assert.deepEqual(post, {
    postId: '987654321',
    groupId: '123456789',
    authorName: 'Nguyen Van A',
    content: 'Pass lại xe đẩy cho bé, còn rất mới...\n\nLiên hệ inbox',
    postUrl: 'https://www.facebook.com/groups/123456789/posts/987654321/',
    postedAt: null,
    imageUrls: [],
    isShare: false,
    hasLink: false,
    source: 'dom',
  });
});

test('ignores posts of other groups and items without an ID', () => {
  const foreign = snapshot({
    links: [{ href: 'https://www.facebook.com/groups/999/posts/1/', text: '1h', ariaLabel: null, inHeading: false }],
  });
  assert.equal(parser.parse(foreign), null);
  assert.equal(parser.parse(snapshot({ links: [{ href: '#', text: '1h', ariaLabel: null, inHeading: false }] })), null);
});

test('falls back to story_fbid, anonymous heading and longest text block', () => {
  const post = parser.parse(
    snapshot({
      links: [{ href: 'https://www.facebook.com/permalink.php?story_fbid=42&id=123456789', text: '5 phút', ariaLabel: null, inHeading: false }],
      headings: ['Người tham gia ẩn danh'],
      textBlocks: ['Người tham gia ẩn danh', 'ngắn', 'Mọi người cho em hỏi bé 6 tháng nên ăn dặm gì ạ?'],
    }),
  );
  assert.equal(post?.postId, '42');
  assert.equal(post?.authorName, 'Người tham gia ẩn danh');
  assert.equal(post?.content, 'Mọi người cho em hỏi bé 6 tháng nên ăn dặm gì ạ?');
});

test('flags posts that carry an anchor leaving Facebook', () => {
  const link = (href: string) => ({ href, text: 'x', ariaLabel: null, inHeading: false });
  const base = typical.links;
  const flagged = (extra: string) => parser.parse(snapshot({ ...typical, links: [...base, link(extra)] }))?.hasLink;
  assert.equal(flagged('https://l.facebook.com/l.php?u=https%3A%2F%2Fshopee.vn%2Fabc'), true);
  assert.equal(flagged('https://shopee.vn/abc'), true);
  assert.equal(flagged('https://www.facebook.com/hashtag/pass'), false);
  assert.equal(flagged('https://scontent.fhan2-1.fna.fbcdn.net/v/a.jpg'), false);
  assert.equal(flagged('#'), false);
  assert.equal(parser.parse(typical)?.hasLink, false);
});

test('reads absolute time hints only', () => {
  assert.match(parser.extractPostedAt(snapshot({ timeHints: ['1791343800'] })) ?? '', /^2026-10-07T/);
  assert.equal(parser.extractPostedAt(snapshot({ timeHints: ['2 giờ'] })), null);
});

test('resolves slug groups and keeps slug in URL when numeric ID is unknown', () => {
  const slugParser = new FacebookPostParser({ groupKeys: ['me.va.be'], numericGroupId: null });
  const post = slugParser.parse(
    snapshot({ links: [{ href: 'https://www.facebook.com/groups/me.va.be/posts/77/', text: '1 ngày', ariaLabel: null, inHeading: false }] }),
  );
  assert.equal(post?.postUrl, 'https://www.facebook.com/groups/me.va.be/posts/77/');
});

test('cleanContent normalises whitespace and empties', () => {
  assert.equal(cleanContent('  \n '), null);
  assert.equal(cleanContent('a\r\nb   \n\n\n\nc See more'), 'a\nb\n\nc');
});
