/** Final post record written to output/posts.json. */
export interface FacebookPost {
  post_id: string;
  group_id: string;
  author_name: string | null;
  content: string | null;
  post_url: string | null;
  posted_at: string | null;
  /** Photo URLs on Facebook's CDN (signed, they expire after a while). */
  image_urls: string[];
}

/** Group reference parsed from CLI input. `key` is the numeric ID or the vanity slug. */
export interface GroupRef {
  key: string;
  isNumeric: boolean;
  url: string;
}

export type PostSource = 'json' | 'dom';

/** Partial post produced by one extractor; merged by PostStore. */
export interface PostCandidate {
  /** Numeric Facebook post ID (without the group prefix). */
  postId: string;
  groupId: string | null;
  authorName: string | null;
  content: string | null;
  postUrl: string | null;
  postedAt: string | null;
  /** Photo URLs; only the JSON source provides them. */
  imageUrls: string[];
  source: PostSource;
}

export interface LinkSnapshot {
  href: string;
  text: string;
  ariaLabel: string | null;
  /** True when the link sits inside a heading (h2/h3/h4) or a <strong>. */
  inHeading: boolean;
}

/**
 * Plain-data copy of one feed item taken in the browser. Parsing happens in Node
 * (FacebookPostParser) so the parser can be unit-tested without Playwright.
 */
export interface PostSnapshot {
  links: LinkSnapshot[];
  /** Text of the dedicated message block ([data-ad-preview="message"] etc.), if any. */
  messageText: string | null;
  /** Texts of top-level dir="auto" blocks, in document order. */
  textBlocks: string[];
  /** Texts of h2/h3/h4 headings (the author line on most posts). */
  headings: string[];
  /** Absolute times found in <abbr data-utime> / <time datetime> (rare on modern Facebook). */
  timeHints: string[];
  /** Total innerText length, used to skip empty placeholders. */
  textLength: number;
}

export interface CrawlStats {
  scrolls: number;
  domItemsSeen: number;
  domItemsWithoutId: number;
  jsonStoriesSeen: number;
  duplicatesSkipped: number;
  foreignPostsSkipped: number;
  stopReason: string;
}

export interface CrawlResult {
  groupId: string;
  posts: FacebookPost[];
  stats: CrawlStats;
}
