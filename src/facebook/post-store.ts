import { containsLink, contentFingerprint } from './post-filter';
import { FacebookPost, GroupRef, PostCandidate } from './types';

export type AddResult = 'added' | 'merged' | 'duplicate' | 'foreign';

type Field = 'authorName' | 'content' | 'postUrl' | 'postedAt' | 'groupId';
const FIELDS: Field[] = ['authorName', 'content', 'postUrl', 'postedAt', 'groupId'];

/** Why a post is left out of the result. */
export type SkipReason = 'shared' | 'link' | 'duplicate_content';

/**
 * Deduplicates posts within one crawl and merges the JSON and DOM views of the same
 * post. JSON values win because they are exact (full text, unix timestamps).
 *
 * Posts the crawler must not return are filtered here, on the merged view, because a
 * post's text may only be complete (or its link/share flag only known) once the JSON
 * source has arrived: re-shares of another post, posts containing a link, and posts
 * whose text repeats an earlier (= newer in the default sort) post. `size` counts the
 * posts that remain, so MAX_POSTS applies to what is actually returned.
 */
export class PostStore {
  private readonly order: string[] = [];
  private readonly json = new Map<string, PostCandidate>();
  private readonly dom = new Map<string, PostCandidate>();
  private numericGroupId: string | null;
  duplicates = 0;
  foreign = 0;
  private resolved: { posts: FacebookPost[]; skipped: Record<SkipReason, number> } | null = null;

  constructor(private readonly group: GroupRef) {
    this.numericGroupId = group.isNumeric ? group.key : null;
  }

  setNumericGroupId(id: string): void {
    this.numericGroupId = id;
  }

  get numericId(): string | null {
    return this.numericGroupId;
  }

  get groupId(): string {
    return this.numericGroupId ?? this.group.key;
  }

  /** Lowercased identifiers that refer to the target group in URLs. */
  get groupKeys(): string[] {
    return [...new Set([this.group.key, this.numericGroupId].filter((k): k is string => !!k).map((k) => k.toLowerCase()))];
  }

  /** Posts that will be returned: everything seen minus shares, link posts and repeated text. */
  get size(): number {
    return this.resolve().posts.length;
  }

  /** Distinct posts seen, filtered or not. Used to notice that scrolling brings nothing new. */
  get seen(): number {
    return this.order.length;
  }

  skipped(reason: SkipReason): number {
    return this.resolve().skipped[reason];
  }

  has(postId: string): boolean {
    return this.json.has(postId) || this.dom.has(postId);
  }

  add(candidate: PostCandidate): AddResult {
    this.resolved = null;
    if (this.isForeign(candidate)) {
      this.foreign++;
      return 'foreign';
    }
    const target = candidate.source === 'json' ? this.json : this.dom;
    const known = this.has(candidate.postId);
    const existing = target.get(candidate.postId);
    if (existing) {
      // Same post seen again from the same source: keep the first, fill gaps only.
      for (const field of FIELDS) existing[field] ??= candidate[field];
      existing.isShare ||= candidate.isShare;
      existing.hasLink ||= candidate.hasLink;
      if (existing.imageUrls.length === 0) existing.imageUrls = candidate.imageUrls;
      this.duplicates++;
      return 'duplicate';
    }
    target.set(candidate.postId, { ...candidate });
    if (!known) {
      this.order.push(candidate.postId);
      return 'added';
    }
    return 'merged';
  }

  toPosts(limit: number): FacebookPost[] {
    return this.resolve().posts.slice(0, limit);
  }

  private resolve(): { posts: FacebookPost[]; skipped: Record<SkipReason, number> } {
    if (this.resolved) return this.resolved;
    const posts: FacebookPost[] = [];
    const skipped: Record<SkipReason, number> = { shared: 0, link: 0, duplicate_content: 0 };
    const seenContent = new Set<string>();

    for (const postId of this.order) {
      const json = this.json.get(postId);
      const dom = this.dom.get(postId);
      const pick = (field: Field) => json?.[field] ?? dom?.[field] ?? null;
      const content = pick('content');

      if (json?.isShare || dom?.isShare) {
        skipped.shared++;
        continue;
      }
      if (json?.hasLink || dom?.hasLink || containsLink(content)) {
        skipped.link++;
        continue;
      }
      const fingerprint = contentFingerprint(content);
      if (fingerprint !== null) {
        if (seenContent.has(fingerprint)) {
          skipped.duplicate_content++;
          continue;
        }
        seenContent.add(fingerprint);
      }

      const groupId = this.numericGroupId ?? pick('groupId') ?? this.group.key;
      posts.push({
        post_id: `${groupId}_${postId}`,
        group_id: groupId,
        author_name: pick('authorName'),
        content,
        post_url: pick('postUrl'),
        posted_at: pick('postedAt'),
        image_urls: json?.imageUrls.length ? json.imageUrls : (dom?.imageUrls ?? []),
      });
    }
    this.resolved = { posts, skipped };
    return this.resolved;
  }

  private isForeign(candidate: PostCandidate): boolean {
    if (candidate.groupId && this.numericGroupId && candidate.groupId !== this.numericGroupId) return true;
    const segment = candidate.postUrl?.match(/\/groups\/([^/?#]+)\//)?.[1];
    if (!segment) return false;
    if (this.groupKeys.includes(segment.toLowerCase())) return false;
    // A numeric segment cannot be judged until the numeric group ID is known.
    return !(this.numericGroupId === null && /^\d+$/.test(segment));
  }
}
