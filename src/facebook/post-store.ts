import { FacebookPost, GroupRef, PostCandidate } from './types';

export type AddResult = 'added' | 'merged' | 'duplicate' | 'foreign';

type Field = 'authorName' | 'content' | 'postUrl' | 'postedAt' | 'groupId';
const FIELDS: Field[] = ['authorName', 'content', 'postUrl', 'postedAt', 'groupId'];

/**
 * Deduplicates posts within one crawl and merges the JSON and DOM views of the same
 * post. JSON values win because they are exact (full text, unix timestamps).
 */
export class PostStore {
  private readonly order: string[] = [];
  private readonly json = new Map<string, PostCandidate>();
  private readonly dom = new Map<string, PostCandidate>();
  private numericGroupId: string | null;
  duplicates = 0;
  foreign = 0;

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

  get size(): number {
    return this.order.length;
  }

  has(postId: string): boolean {
    return this.json.has(postId) || this.dom.has(postId);
  }

  add(candidate: PostCandidate): AddResult {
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
    return this.order.slice(0, limit).map((postId) => {
      const json = this.json.get(postId);
      const dom = this.dom.get(postId);
      const pick = (field: Field) => json?.[field] ?? dom?.[field] ?? null;
      const groupId = this.numericGroupId ?? pick('groupId') ?? this.group.key;
      return {
        post_id: `${groupId}_${postId}`,
        group_id: groupId,
        author_name: pick('authorName'),
        content: pick('content'),
        post_url: pick('postUrl'),
        posted_at: pick('postedAt'),
        image_urls: json?.imageUrls.length ? json.imageUrls : (dom?.imageUrls ?? []),
      };
    });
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
