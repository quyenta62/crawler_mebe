import path from 'node:path';
import { loadConfig } from './config/config';
import { hasLoginCookie, openBrowser, saveStorageState } from './facebook/browser';
import { CheckpointError, CrawlerError, LoginRequiredError } from './facebook/errors';
import { redactUrl } from './facebook/session-guard';
import { logger, setLogLevel } from './utils/logger';
import { errorMessage, sleep } from './utils/retry';

/**
 * Opens a visible browser on the Facebook login page and waits for the user to log
 * in by hand (including any 2FA or security check, which only the user completes).
 * Credentials never pass through this program; only the resulting cookies are saved.
 */

const POLL_MS = 2_000;
const BLOCKED_URL = /\/login|\/checkpoint|two_step_verification|\/recover|\/captcha/i;

async function main(): Promise<number> {
  const config = loadConfig();
  setLogLevel(config.logLevel);
  const target = path.relative(process.cwd(), config.storageStatePath);

  const session = await openBrowser(config, { headless: false, useStorageState: false });
  let browserClosed = false;
  session.browser.on('disconnected', () => (browserClosed = true));

  try {
    await session.page.goto('https://www.facebook.com/login', { waitUntil: 'domcontentloaded' });
    process.stdout.write(
      `\nA browser window is open. Log in to Facebook there (complete 2FA yourself if asked).\n` +
        `Waiting up to ${Math.round(config.loginTimeoutMs / 1000)} s. The session will be saved to ${target}.\n\n`,
    );

    const deadline = Date.now() + config.loginTimeoutMs;
    while (Date.now() < deadline) {
      if (browserClosed || session.page.isClosed()) {
        throw new LoginRequiredError('The browser was closed before login finished; no session was saved');
      }
      const url = session.page.url();
      if ((await hasLoginCookie(session.context)) && !BLOCKED_URL.test(url)) {
        // Let Facebook finish setting its remaining cookies.
        await sleep(3_000);
        await saveStorageState(session.context, config.storageStatePath);
        logger.info('Facebook session saved', { file: target, at: redactUrl(url) });
        process.stdout.write(`\nSession saved to ${target} (permissions 600). Do not commit or share this file.\n`);
        return 0;
      }
      await sleep(POLL_MS);
    }
    const url = session.page.isClosed() ? '' : session.page.url();
    if (/\/checkpoint|two_step_verification/i.test(url)) {
      throw new CheckpointError('Login is stuck at a Facebook security check; no session was saved');
    }
    throw new LoginRequiredError(`Login was not completed within ${Math.round(config.loginTimeoutMs / 1000)} s; no session was saved`);
  } finally {
    await session.close();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    if (error instanceof CrawlerError) {
      logger.error(`${error.code}: ${error.message}`);
      if (error.hint && error.code !== 'LOGIN_REQUIRED') process.stderr.write(`\n${error.hint}\n`);
      process.exit(error.exitCode);
    }
    logger.error(`Login failed: ${errorMessage(error)}`);
    process.exit(1);
  },
);
