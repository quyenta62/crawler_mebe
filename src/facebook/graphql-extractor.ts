import { unixSecondsToIso } from '../utils/time';
import { PostCandidate } from './types';

/**
 * Extracts posts from the JSON Facebook already delivered to the browser: the
 * <script type="application/json"> blobs in the initial HTML and the responses of
 * /api/graphql/ while scrolling. Field paths are internal and may change, so the
 * extractor searches for well-known keys instead of relying on fixed paths.
 */

type JsonObject = Record<string, unknown>;

/** Branches that hold other stories or comments rather than the post itself. */
const SKIP_KEYS = new Set([
  'attached_story',
  'feedback',
  'comment_list_renderer',
  'comments',
  'interesting_top_level_comments',
  'top_level_comments',
]);
const MAX_SEARCH_NODES = 20_000;
export const MAX_IMAGES_PER_POST = 10;
const FBCDN_URL = /^https:\/\/[a-z0-9.-]+\.fbcdn\.net\//i;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Parses a Facebook JSON payload: a single document or newline-delimited documents. */
export function parseJsonPayload(text: string): unknown[] {
  const body = text.replace(/^for \(;;\);/, '').trim();
  if (!body) return [];
  try {
    return [JSON.parse(body)];
  } catch {
    const documents: unknown[] = [];
    for (const line of body.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      try {
        documents.push(JSON.parse(trimmed));
      } catch {
        // Partial or non-JSON line: ignore.
      }
    }
    return documents;
  }
}

/** Breadth-first search inside `root` (skipping SKIP_KEYS) for the shallowest match. */
function findFirst<T>(root: unknown, pick: (key: string, value: unknown) => T | null): T | null {
  const queue: unknown[] = [root];
  let visited = 0;
  while (queue.length > 0 && visited++ < MAX_SEARCH_NODES) {
    const node = queue.shift();
    if (Array.isArray(node)) {
      queue.push(...node);
    } else if (isObject(node)) {
      for (const [key, value] of Object.entries(node)) {
        if (SKIP_KEYS.has(key)) continue;
        const found = pick(key, value);
        if (found !== null) return found;
        if (typeof value === 'object' && value !== null) queue.push(value);
      }
    }
  }
  return null;
}

function isStory(node: JsonObject): boolean {
  const typename = node.__typename;
  return (typename === 'Story' || typename === undefined) && typeof node.post_id === 'string' && /^\d+$/.test(node.post_id);
}

function imageUri(value: unknown): string | null {
  if (!isObject(value)) return null;
  const uri = asString(value.uri);
  return uri && FBCDN_URL.test(uri) ? uri : null;
}

/**
 * Photos live under attachments[].styles.attachment: `media.photo_image` for a single
 * photo, `all_subattachments.nodes[].media.{image,viewer_image}` for albums (the
 * two/three/..._photos_subattachments branches repeat the same media). The medium
 * size is kept: photo_image, then image, then the large viewer_image. Author avatars
 * (profile_picture) and shared stories are excluded.
 */
function extractImageUrls(story: JsonObject): string[] {
  const attachments = findFirst(story, (key, value) => (key === 'attachments' && Array.isArray(value) ? value : null));
  if (!attachments) return [];

  const images = new Map<string, string>();
  const queue: unknown[] = [attachments];
  let visited = 0;
  while (queue.length > 0 && images.size < MAX_IMAGES_PER_POST && visited++ < MAX_SEARCH_NODES) {
    const node = queue.shift();
    if (Array.isArray(node)) {
      queue.push(...node);
    } else if (isObject(node)) {
      const uri = imageUri(node.photo_image) ?? imageUri(node.image) ?? imageUri(node.viewer_image);
      if (uri) {
        const key = asString(node.id) ?? uri.split('?')[0];
        if (!images.has(key)) images.set(key, uri);
        continue;
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'profile_picture' || key === 'attached_story' || SKIP_KEYS.has(key)) continue;
        if (typeof value === 'object' && value !== null) queue.push(value);
      }
    }
  }
  return [...images.values()];
}

/** Branches that never belong to the post's own link/share state (comments, other stories). */
const NOISE_KEYS = new Set([...SKIP_KEYS].filter((key) => key !== 'attached_story'));

/** Breadth-first walk of one story (without comments/feedback) until `matches` is true. */
function storyContains(story: JsonObject, matches: (node: JsonObject) => boolean): boolean {
  const queue: unknown[] = [story];
  let visited = 0;
  while (queue.length > 0 && visited++ < MAX_SEARCH_NODES) {
    const node = queue.shift();
    if (Array.isArray(node)) {
      queue.push(...node);
    } else if (isObject(node)) {
      if (matches(node)) return true;
      for (const [key, value] of Object.entries(node)) {
        if (NOISE_KEYS.has(key)) continue;
        if (typeof value === 'object' && value !== null) queue.push(value);
      }
    }
  }
  return false;
}

/**
 * A post that re-shares another one carries the original as `attached_story`; on
 * ordinary posts the key is absent or null. extractStories never enters that branch,
 * so the original is not reported as a post of its own.
 */
function isSharedStory(story: JsonObject): boolean {
  return storyContains(story, (node) => isObject(node.attached_story));
}

/**
 * Links outside the text: Facebook marks URLs in the message (`ranges[].entity`) and
 * link-preview cards (`attachments[].…target`) with `__typename: "ExternalUrl"`.
 */
function hasExternalUrl(story: JsonObject): boolean {
  return storyContains(story, (node) => node.__typename === 'ExternalUrl');
}

function storyToCandidate(story: JsonObject): PostCandidate {
  const postId = story.post_id as string;

  const postUrl =
    asString(story.url) ??
    asString(story.permalink_url) ??
    findFirst(story, (key, value) =>
      (key === 'url' || key === 'permalink_url') && typeof value === 'string' && value.includes(`/${postId}`) ? value : null,
    );

  const authorName = findFirst(story, (key, value) => {
    if (key !== 'actors' || !Array.isArray(value) || !isObject(value[0])) return null;
    return asString(value[0].name);
  });

  const content = findFirst(story, (key, value) => (key === 'message' && isObject(value) ? asString(value.text) : null));

  const creationTime = findFirst(story, (key, value) =>
    key === 'creation_time' && typeof value === 'number' ? value : null,
  );

  const groupId =
    findFirst(story, (key, value) =>
      key === 'to' && isObject(value) && value.__typename === 'Group' ? asString(value.id) : null,
    ) ?? postUrl?.match(/\/groups\/(\d+)\//)?.[1] ?? null;

  return {
    postId,
    groupId,
    authorName,
    content,
    postUrl,
    postedAt: creationTime === null ? null : unixSecondsToIso(creationTime),
    imageUrls: extractImageUrls(story),
    isShare: isSharedStory(story),
    hasLink: hasExternalUrl(story),
    source: 'json',
  };
}

/**
 * Walks a parsed JSON document and returns every post Story. Shared stories and the
 * comment/feedback branches (which carry comment IDs in `post_id`) are not entered.
 */
export function extractStories(root: unknown): PostCandidate[] {
  const results: PostCandidate[] = [];
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
    } else if (isObject(node)) {
      if (isStory(node)) results.push(storyToCandidate(node));
      const entries = Object.entries(node);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, value] = entries[i];
        if (!SKIP_KEYS.has(key) && typeof value === 'object' && value !== null) stack.push(value);
      }
    }
  }
  return results;
}

export function extractStoriesFromText(text: string): PostCandidate[] {
  // Cheap pre-check: most Facebook payloads contain no posts at all.
  if (!text.includes('"post_id"')) return [];
  return parseJsonPayload(text).flatMap(extractStories);
}

/** Finds the numeric group ID in the group page HTML. */
export function extractGroupIdFromHtml(html: string): string | null {
  const patterns = [/"groupID":"(\d+)"/, /fb:\/\/group\/(?:\?id=)?(\d+)/, /"group_id":"(\d+)"/, /"groupId":"(\d+)"/];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return match[1];
  }
  return null;
}
