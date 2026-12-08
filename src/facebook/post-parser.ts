import { unixSecondsToIso, toLocalIso } from '../utils/time';
import { LinkSnapshot, PostCandidate, PostSnapshot } from './types';

/** /groups/<id-or-slug>/posts/<id> and /groups/<id-or-slug>/permalink/<id> */
const GROUP_POST_PATH = /\/groups\/([^/?#]+)\/(?:posts|permalink)\/(\d+)/;
/** permalink.php?story_fbid=<id>, ?multi_permalinks=<id> */
const STORY_QUERY = /[?&](?:story_fbid|multi_permalinks)=(\d+)/;
const PROFILE_PATHS = [/\/groups\/[^/]+\/user\/\d+/, /\/profile\.php\?id=\d+/, /\/people\/[^/]+\/\d+/];
const NON_PROFILE_SEGMENTS = new Set([
  'groups', 'hashtag', 'events', 'photo', 'photo.php', 'photos', 'watch', 'pages', 'reel', 'stories',
  'marketplace', 'gaming', 'login', 'help', 'policies', 'privacy', 'permalink.php', 'story.php', 'sharer',
]);
/** Hosts that are Facebook itself (including CDN and messenger), not a link out. */
const INTERNAL_HOSTS = /(^|\.)(facebook\.com|fb\.com|messenger\.com|fbcdn\.net)$/;
const TRAILING_SEE_MORE = /\s*(?:…|\.\.\.)?\s*(?:Xem thêm|See more)\s*$/i;

export interface ParserContext {
  /** Accepted group identifiers in links: the numeric ID and/or vanity slug, lowercased. */
  groupKeys: string[];
  /** Numeric group ID once resolved, used for canonical URLs. */
  numericGroupId: string | null;
}

function safeUrl(href: string): URL | null {
  try {
    return new URL(href, 'https://www.facebook.com');
  } catch {
    return null;
  }
}

function firstLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find((line) => line.length > 0) ?? '';
}

export function cleanContent(text: string | null | undefined): string | null {
  if (!text) return null;
  const cleaned = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(TRAILING_SEE_MORE, '')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Parses a DOM snapshot of one feed item. Pure and synchronous so it can be
 * unit-tested with fixtures; all browser access happens in group.ts.
 */
export class FacebookPostParser {
  constructor(private readonly context: ParserContext) {}

  parse(snapshot: PostSnapshot): PostCandidate | null {
    const postId = this.extractPostId(snapshot);
    if (!postId) return null;
    return {
      postId,
      groupId: this.context.numericGroupId,
      authorName: this.extractAuthor(snapshot),
      content: this.extractContent(snapshot),
      postUrl: this.extractPostUrl(snapshot, postId),
      postedAt: this.extractPostedAt(snapshot),
      // Images come from the JSON source only: feed <img> tags are not rendered yet when snapshotted.
      imageUrls: [],
      // A re-share cannot be told apart in the DOM; only the JSON source flags it.
      isShare: false,
      hasLink: snapshot.links.some((link) => this.isExternalLink(link.href)),
      source: 'dom',
    };
  }

  /**
   * The post's own ID appears in its timestamp link and its comment links, so the
   * most frequent ID among links into this group wins over IDs of linked posts.
   */
  extractPostId(snapshot: PostSnapshot): string | null {
    const counts = new Map<string, number>();
    for (const link of snapshot.links) {
      const match = link.href.match(GROUP_POST_PATH);
      if (match && this.isTargetGroup(match[1])) {
        counts.set(match[2], (counts.get(match[2]) ?? 0) + 1);
      }
    }
    if (counts.size > 0) {
      return [...counts.entries()].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
    }
    for (const link of snapshot.links) {
      const match = link.href.match(STORY_QUERY);
      if (match) return match[1];
    }
    return null;
  }

  extractAuthor(snapshot: PostSnapshot): string | null {
    const named = (link: LinkSnapshot) => firstLine(link.text).length > 0;
    const headingProfile = snapshot.links.find((link) => link.inHeading && named(link) && this.isProfileLink(link.href));
    if (headingProfile) return firstLine(headingProfile.text).slice(0, 200);

    const anyGroupUser = snapshot.links.find((link) => named(link) && /\/groups\/[^/]+\/user\/\d+/.test(link.href));
    if (anyGroupUser) return firstLine(anyGroupUser.text).slice(0, 200);

    // Anonymous posts have a heading but no profile link.
    const heading = snapshot.headings.map(firstLine).find((text) => text.length > 0);
    return heading ? heading.slice(0, 200) : null;
  }

  extractContent(snapshot: PostSnapshot): string | null {
    const message = cleanContent(snapshot.messageText);
    if (message) return message;

    // Fallback: longest standalone text block that is not the header. Approximate:
    // may be truncated by "See more" or pick up a comment when no message block exists.
    const headerTexts = new Set([...snapshot.headings.map(firstLine), ...snapshot.links.map((l) => firstLine(l.text))]);
    const blocks = snapshot.textBlocks.filter((text) => !headerTexts.has(firstLine(text)) && text.length >= 2);
    if (blocks.length === 0) return null;
    return cleanContent(blocks.reduce((longest, text) => (text.length > longest.length ? text : longest)));
  }

  extractPostUrl(snapshot: PostSnapshot, postId: string): string | null {
    let groupSegment = this.context.numericGroupId;
    if (!groupSegment) {
      const link = snapshot.links.find((l) => {
        const match = l.href.match(GROUP_POST_PATH);
        return match !== null && match[2] === postId;
      });
      groupSegment = link?.href.match(GROUP_POST_PATH)?.[1] ?? this.context.groupKeys[0] ?? null;
    }
    return groupSegment ? `https://www.facebook.com/groups/${groupSegment}/posts/${postId}/` : null;
  }

  /** Only absolute times are returned. Relative labels ("2 giờ", "3h") yield null. */
  extractPostedAt(snapshot: PostSnapshot): string | null {
    for (const hint of snapshot.timeHints) {
      const value = hint.trim();
      if (/^\d{9,11}$/.test(value)) {
        const iso = unixSecondsToIso(Number(value));
        if (iso) return iso;
        continue;
      }
      const parsed = Date.parse(value);
      if (!Number.isNaN(parsed)) return toLocalIso(new Date(parsed));
    }
    return null;
  }

  private isTargetGroup(segment: string): boolean {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      // keep raw segment
    }
    return this.context.groupKeys.includes(decoded.toLowerCase());
  }

  /** Links that leave Facebook, including its l.facebook.com redirector. */
  private isExternalLink(href: string): boolean {
    const url = safeUrl(href);
    if (!url || !/^https?:$/.test(url.protocol)) return false;
    const host = url.hostname.toLowerCase();
    if (host === 'l.facebook.com' || host === 'lm.facebook.com') return true;
    return !INTERNAL_HOSTS.test(host);
  }

  private isProfileLink(href: string): boolean {
    if (PROFILE_PATHS.some((pattern) => pattern.test(href))) return true;
    const url = safeUrl(href);
    if (!url || !/(^|\.)facebook\.com$/.test(url.hostname)) return false;
    const segments = url.pathname.split('/').filter(Boolean);
    return segments.length === 1 && !NON_PROFILE_SEGMENTS.has(segments[0].toLowerCase());
  }
}
