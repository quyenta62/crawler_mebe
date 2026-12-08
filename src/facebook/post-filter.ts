/**
 * Pure helpers behind the "skip this post" rules: posts with links, and posts whose
 * text repeats an earlier post. (Shared posts are detected structurally in the
 * extractors, not from text.)
 */

/** Top-level domains accepted for links written without a scheme ("shopee.vn/abc"). */
const BARE_DOMAIN_TLDS = [
  'com', 'net', 'org', 'vn', 'info', 'biz', 'me', 'io', 'xyz', 'shop', 'store', 'vip', 'ly', 'gl', 'be', 'tv', 'edu', 'gov',
  'link', 'site', 'online', 'top', 'app',
];

const SCHEME_URL = /\b[a-z][a-z0-9+.-]*:\/\/\S+/i;
const WWW_URL = /\bwww\.[a-z0-9-]+\.[a-z]{2,}/i;
/**
 * "shopee.vn", "bit.ly/x", "zalo.me/0900...". The label must not be glued to a
 * letter/digit/@ before it, so e-mail addresses and Vietnamese words stuck to a full
 * stop ("ship.Com" after "ạ") are not mistaken for links.
 */
const BARE_DOMAIN = new RegExp(
  `(?<![\\p{L}\\p{N}@._-])(?:[a-z0-9-]+\\.)+(?:${BARE_DOMAIN_TLDS.join('|')})(?![\\p{L}\\p{N}-])`,
  'iu',
);

/** True when the text contains a URL, with or without scheme. */
export function containsLink(text: string | null | undefined): boolean {
  if (!text) return false;
  return SCHEME_URL.test(text) || WWW_URL.test(text) || BARE_DOMAIN.test(text);
}

/**
 * Key used to recognise "the same text": case, accents' composition, punctuation,
 * emoji and whitespace differences are ignored; letters (with their Vietnamese
 * diacritics) and digits are kept. Returns null when there is no text to compare, so
 * photo-only posts are never treated as duplicates of each other.
 */
export function contentFingerprint(text: string | null | undefined): string | null {
  if (!text) return null;
  const key = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return key.length > 0 ? key : null;
}
