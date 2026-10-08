/**
 * Every DOM selector the crawler relies on lives here. Facebook's CSS classes are
 * obfuscated and change often, so only roles, ARIA and data attributes are used.
 * When Facebook changes its markup, this file and post-parser.ts are the places to fix.
 */
export const SELECTORS = {
  feed: '[role="feed"]',
  /** Tried in order; the first selector that matches anything wins. */
  feedItems: ['[role="feed"] > div', '[role="article"]:not([role="article"] [role="article"])'],
  messageBlocks: [
    '[data-ad-preview="message"]',
    '[data-ad-comet-preview="message"]',
    '[data-ad-rendering-role="story_message"]',
  ],
  /** Timestamp/permalink anchors whose real href Facebook only fills in on hover/focus. */
  lazyLinks: ['a[href="#"]', 'a[role="link"]:not([href])'],
  passwordInput: 'input[name="pass"]',
  loginDialogPassword: '[role="dialog"] input[name="pass"]',
  captcha: [
    'iframe[src*="captcha" i]',
    'iframe[src*="recaptcha" i]',
    'iframe[src*="arkoselabs" i]',
    '#captcha',
    '[id*="captcha" i]',
  ],
} as const;

/** Attributes the crawler sets on feed items to track them between scrolls. */
export const CRAWLER_ATTRS = {
  index: 'data-crawler-idx',
  done: 'data-crawler-done',
} as const;
