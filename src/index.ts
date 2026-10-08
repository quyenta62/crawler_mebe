import path from 'node:path';
import { parseArgs, USAGE } from './cli/args';
import { loadConfig } from './config/config';
import { BrowserSession, openBrowser } from './facebook/browser';
import { CrawlerError, CrawlTimeoutError, LoginRequiredError } from './facebook/errors';
import { crawlGroup } from './facebook/group';
import { PostStore } from './facebook/post-store';
import { CrawlResult } from './facebook/types';
import { saveDebugDump } from './output/debug-dump';
import { writePostsJson } from './output/json-writer';
import { printCompleted, printPosts, printStart } from './output/terminal-printer';
import { logger, setLogLevel } from './utils/logger';
import { errorMessage } from './utils/retry';

/** Extra time on top of CRAWL_TIMEOUT_MS before the hard timeout kills a hung crawl. */
const HARD_TIMEOUT_GRACE_MS = 30_000;

function reportError(error: unknown): number {
  if (error instanceof CrawlerError) {
    logger.error(`${error.code}: ${error.message}`);
    if (error.hint) process.stderr.write(`\n${error.hint}\n`);
    return error.exitCode;
  }
  logger.error(`Unexpected error: ${errorMessage(error)}`);
  if (error instanceof Error && error.stack) logger.debug(error.stack);
  return 1;
}

async function main(): Promise<number> {
  let args;
  let config;
  try {
    args = parseArgs(process.argv.slice(2));
    if (args.help || !args.group) {
      process.stdout.write(`${USAGE}\n`);
      return 0;
    }
    config = loadConfig(args.overrides);
  } catch (error) {
    return reportError(error);
  }
  setLogLevel(config.logLevel);
  const group = args.group;
  const outputPath = path.relative(process.cwd(), config.outputPath) || config.outputPath;

  printStart(group.key);
  logger.info('Configuration', {
    headless: config.headless,
    maxPosts: config.maxPosts,
    maxScrolls: config.maxScrolls,
    crawlTimeoutMs: config.crawlTimeoutMs,
    feedSort: config.feedSort,
  });

  const store = new PostStore(group);
  let session: BrowserSession | undefined;
  let hardTimer: NodeJS.Timeout | undefined;

  const onSignal = (signal: NodeJS.Signals) => {
    logger.warn(`Received ${signal}, closing browser`);
    void session?.close().finally(() => process.exit(130));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    session = await openBrowser(config, { headless: config.headless, useStorageState: true });
    const hardTimeout = new Promise<never>((_, reject) => {
      hardTimer = setTimeout(() => reject(new CrawlTimeoutError(config.crawlTimeoutMs)), config.crawlTimeoutMs + HARD_TIMEOUT_GRACE_MS);
    });
    const result: CrawlResult = await Promise.race([crawlGroup(session, group, config, store), hardTimeout]);

    if (result.posts.length === 0) {
      await saveDebugDump(session.page, config.debugDir, 'no-posts');
      await writePostsJson(config.outputPath, []);
      throw new CrawlerError(
        'NO_POSTS',
        'The group feed loaded but no posts could be extracted',
        'Facebook markup may have changed. Check the debug dump in output/debug/ and src/facebook/selectors.ts.',
      );
    }

    printPosts(result.posts);
    await writePostsJson(config.outputPath, result.posts);
    printCompleted(result.posts.length, outputPath);
    if (result.stats.stopReason === 'login_wall') {
      // Results are kept, but the run is not a success: Facebook stopped it.
      return reportError(
        new LoginRequiredError(
          `Facebook showed a login dialog after ${result.posts.length} post(s); more posts need a logged-in session`,
        ),
      );
    }
    return 0;
  } catch (error) {
    await saveDebugDump(session?.page, config.debugDir, error instanceof CrawlerError ? error.code.toLowerCase() : 'error');
    // Keep whatever was collected before the failure so the run is not wasted.
    const partial = store.toPosts(config.maxPosts);
    if (partial.length > 0) {
      await writePostsJson(config.outputPath, partial).catch(() => undefined);
      logger.warn(`Saved ${partial.length} posts collected before the error (partial result)`, { file: outputPath });
    }
    return reportError(error);
  } finally {
    clearTimeout(hardTimer);
    await session?.close();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`Fatal: ${errorMessage(error)}\n`);
    process.exit(1);
  },
);
