import { FacebookPost } from '../facebook/types';
import { toDisplayTime } from '../utils/time';

const SEPARATOR = '-'.repeat(40);
/** Terminal output is for eyeballing; the JSON file always has the full content. */
const MAX_CONTENT_CHARS = 1_000;

function out(line = ''): void {
  process.stdout.write(`${line}\n`);
}

export function printStart(groupKey: string): void {
  out('Starting Facebook crawler...');
  out();
  out(`Group: ${groupKey}`);
  out();
}

export function printPosts(posts: FacebookPost[]): void {
  out(`Posts found: ${posts.length}`);
  out();
  for (const post of posts) {
    const content = post.content ?? '(no text)';
    out(SEPARATOR);
    out(`Post ID: ${post.post_id}`);
    out(`Author: ${post.author_name ?? '(unknown)'}`);
    out(`Posted at: ${post.posted_at ? toDisplayTime(post.posted_at) : '(unknown)'}`);
    out(`URL: ${post.post_url ?? '(unknown)'}`);
    out(`Images: ${post.image_urls.length}`);
    out('Content:');
    out(content.length > MAX_CONTENT_CHARS ? `${content.slice(0, MAX_CONTENT_CHARS)}… [truncated in terminal]` : content);
  }
  if (posts.length > 0) out(SEPARATOR);
  out();
}

export function printCompleted(count: number, outputPath: string): void {
  out('Crawl completed.');
  out();
  out(`Posts found: ${count}`);
  out(`Saved to: ${outputPath}`);
}
