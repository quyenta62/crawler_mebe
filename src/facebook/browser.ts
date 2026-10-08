import fs from 'node:fs/promises';
import path from 'node:path';
import { Browser, BrowserContext, chromium, Page } from 'playwright';
import { CrawlerConfig } from '../config/config';
import { logger } from '../utils/logger';
import { errorMessage } from '../utils/retry';
import { CrawlerError, LoginRequiredError } from './errors';

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  /** True when a storage state with a logged-in cookie was loaded. */
  hasSession: boolean;
  close(): Promise<void>;
}

export interface OpenBrowserOptions {
  headless: boolean;
  /** Load STORAGE_STATE_PATH if it exists. */
  useStorageState: boolean;
}

interface StoredCookie {
  name: string;
  domain: string;
  expires: number;
}

/** Facebook sets c_user only for logged-in sessions. */
export const LOGGED_IN_COOKIE = 'c_user';

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Validates the storage state file and reports whether it holds a usable login cookie. */
async function inspectStorageState(filePath: string): Promise<boolean> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new LoginRequiredError(`Session file ${filePath} is unreadable or not valid JSON (${errorMessage(error)})`);
  }
  const cookies = (parsed as { cookies?: StoredCookie[] }).cookies;
  if (!Array.isArray(cookies)) {
    throw new LoginRequiredError(`Session file ${filePath} is not a Playwright storage state`);
  }

  const stat = await fs.stat(filePath);
  if ((stat.mode & 0o077) !== 0) {
    logger.warn('Session file is readable by other users; run: chmod 600 ' + filePath);
  }

  const loginCookie = cookies.find((c) => c.name === LOGGED_IN_COOKIE && c.domain.endsWith('facebook.com'));
  if (!loginCookie) {
    logger.warn('Session file has no Facebook login cookie; continuing as logged out');
    return false;
  }
  if (loginCookie.expires > 0 && loginCookie.expires * 1000 < Date.now()) {
    throw new LoginRequiredError('Facebook session in the session file has expired');
  }
  return true;
}

export async function openBrowser(config: CrawlerConfig, options: OpenBrowserOptions): Promise<BrowserSession> {
  let storageState: string | undefined;
  let hasSession = false;
  if (options.useStorageState) {
    if (await fileExists(config.storageStatePath)) {
      hasSession = await inspectStorageState(config.storageStatePath);
      storageState = config.storageStatePath;
      logger.info('Loaded Facebook session', { file: path.relative(process.cwd(), config.storageStatePath) });
    } else {
      logger.warn('No Facebook session file found; continuing as logged out (run `npm run login` to create one)', {
        file: path.relative(process.cwd(), config.storageStatePath),
      });
    }
  }

  if (!options.headless && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new CrawlerError(
      'INVALID_INPUT',
      'Headed mode needs a display but neither DISPLAY nor WAYLAND_DISPLAY is set',
      'Run from a desktop session or set HEADLESS=true.',
    );
  }

  let browser: Browser;
  try {
    browser = await chromium.launch({ headless: options.headless });
  } catch (error) {
    const message = errorMessage(error);
    const hint = /Executable doesn't exist/i.test(message)
      ? 'Run `npx playwright install chromium`.'
      : /shared libraries|dependencies/i.test(message)
        ? 'Run `sudo npx playwright install-deps chromium`.'
        : undefined;
    throw new CrawlerError('NAVIGATION_FAILED', `Could not launch Chromium: ${message.split('\n')[0]}`, hint);
  }

  const context = await browser.newContext({
    storageState,
    locale: config.locale,
    timezoneId: config.timezone,
    viewport: { width: 1280, height: 900 },
  });
  context.setDefaultNavigationTimeout(config.navTimeoutMs);
  context.setDefaultTimeout(15_000);
  const page = await context.newPage();

  let closed = false;
  return {
    browser,
    context,
    page,
    hasSession,
    async close() {
      if (closed) return;
      closed = true;
      await browser.close().catch((error) => logger.debug('Browser close failed', { error: errorMessage(error) }));
    },
  };
}

export async function hasLoginCookie(context: BrowserContext): Promise<boolean> {
  const cookies = await context.cookies('https://www.facebook.com');
  return cookies.some((cookie) => cookie.name === LOGGED_IN_COOKIE && cookie.value.length > 0);
}

/** Writes the storage state atomically with owner-only permissions. */
export async function saveStorageState(context: BrowserContext, filePath: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  const state = await context.storageState();
  await fs.writeFile(tmpPath, JSON.stringify(state, null, 2), { mode: 0o600 });
  await fs.rename(tmpPath, filePath);
  await fs.chmod(filePath, 0o600);
}
