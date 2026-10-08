import { Page } from 'playwright';
import { CheckpointError, GroupUnavailableError, LoginRequiredError } from './errors';
import { SELECTORS } from './selectors';

/**
 * Detects pages where Facebook blocks access (login wall, checkpoint, CAPTCHA,
 * unavailable group). The crawler stops on all of them; it never dismisses
 * dialogs or tries to get around them.
 */

const LOGIN_URL = /facebook\.com\/(login(\/|\.php)?|recover\/)|\/login\/\?|login\.php/i;
const CHECKPOINT_URL = /\/checkpoint(\/|\?|$)|two_step_verification|\/captcha|\/challenge|\/disabled\//i;
const UNAVAILABLE_TEXT = [
  /this content isn.t available/i,
  /this page isn.t available/i,
  /nội dung này hiện không (hiển thị|khả dụng)/i,
  /bạn hiện không xem được nội dung này/i,
  /trang này không (hiển thị|khả dụng)/i,
];
const PRIVATE_TEXT = [
  /join (this )?group to (view|see)/i,
  /this group is private/i,
  /tham gia nhóm (này )?để (xem|tham gia)/i,
  /đây là nhóm riêng tư/i,
];

export interface GuardContext {
  hasSession: boolean;
}

/** Path only, so logs never contain tokens from the query string. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '<invalid url>';
  }
}

async function anyVisible(page: Page, selectors: readonly string[]): Promise<boolean> {
  for (const selector of selectors) {
    if (await page.locator(selector).first().isVisible().catch(() => false)) return true;
  }
  return false;
}

/** Throws when the current page is a login redirect, checkpoint or CAPTCHA. */
export async function assertNotBlocked(page: Page, context: GuardContext): Promise<void> {
  const url = page.url();
  if (CHECKPOINT_URL.test(url)) {
    throw new CheckpointError(`Facebook redirected to a security checkpoint (${redactUrl(url)})`);
  }
  if (LOGIN_URL.test(url)) {
    throw new LoginRequiredError(
      context.hasSession
        ? `Facebook session is expired or invalid: redirected to ${redactUrl(url)}`
        : `Facebook requires login to view this group: redirected to ${redactUrl(url)}`,
    );
  }
  if (await anyVisible(page, SELECTORS.captcha)) {
    throw new CheckpointError('Facebook is showing a CAPTCHA');
  }
}

/** True when a login dialog covers the page (typical for logged-out visitors after a few scrolls). */
export async function hasLoginWall(page: Page): Promise<boolean> {
  return page.locator(SELECTORS.loginDialogPassword).first().isVisible().catch(() => false);
}

/** Called when the feed never appeared: always throws the most specific error it can. */
export async function diagnoseMissingFeed(page: Page, context: GuardContext): Promise<never> {
  await assertNotBlocked(page, context);
  const bodyText = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '');

  if (UNAVAILABLE_TEXT.some((pattern) => pattern.test(bodyText))) {
    throw new GroupUnavailableError('Facebook says this group or content is not available (deleted, wrong ID, or no access)');
  }
  if (PRIVATE_TEXT.some((pattern) => pattern.test(bodyText))) {
    throw new GroupUnavailableError('This group is private and the current account is not a member');
  }
  if (await anyVisible(page, [SELECTORS.passwordInput])) {
    throw new LoginRequiredError(
      context.hasSession
        ? 'Facebook shows a login form even though a session was loaded; the session is probably expired'
        : 'Facebook shows a login form instead of the group feed; a logged-in session is required',
    );
  }
  throw new GroupUnavailableError(
    'Group feed ([role="feed"]) not found. The group may be inaccessible, or Facebook changed its markup (see the debug dump)',
  );
}
