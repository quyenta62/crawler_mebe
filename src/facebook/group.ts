import { Page, Response } from 'playwright';
import { CrawlerConfig } from '../config/config';
import { logger } from '../utils/logger';
import { errorMessage, isNetworkError, sleep, withRetry } from '../utils/retry';
import { BrowserSession } from './browser';
import { CrawlerError, GroupUnavailableError, LoginRequiredError } from './errors';
import { extractGroupIdFromHtml, extractStoriesFromText } from './graphql-extractor';
import { FacebookPostParser } from './post-parser';
import { PostStore } from './post-store';
import { CRAWLER_ATTRS, SELECTORS } from './selectors';
import { assertNotBlocked, diagnoseMissingFeed, hasLoginWall, redactUrl } from './session-guard';
import { CrawlResult, CrawlStats, GroupRef, PostSnapshot } from './types';

/** Feed items with less text than this are still loading placeholders. */
const MIN_ITEM_TEXT = 20;
/** Unidentified items get this many rounds (with a hover/focus nudge) before being given up. */
const MAX_ID_ATTEMPTS = 3;
const FEED_WAIT_MS = 20_000;

interface IndexedSnapshot extends PostSnapshot {
  idx: number;
}

interface SnapshotArgs {
  itemSelectors: readonly string[];
  messageSelectors: readonly string[];
  idxAttr: string;
  doneAttr: string;
  minText: number;
}

/**
 * Runs inside the page. Copies each unprocessed feed item into plain data.
 * Must stay self-contained (no imports, no helpers from this module).
 */
function snapshotFeedItems(args: SnapshotArgs): IndexedSnapshot[] {
  let items: Element[] = [];
  for (const selector of args.itemSelectors) {
    items = Array.from(document.querySelectorAll(selector));
    if (items.length > 0) break;
  }
  const root = document.documentElement;
  let counter = Number(root.getAttribute('data-crawler-counter') ?? '0');
  const results: IndexedSnapshot[] = [];

  for (const item of items) {
    if (item.hasAttribute(args.doneAttr)) continue;
    const fullText = ((item as HTMLElement).innerText ?? '').trim();
    if (fullText.length < args.minText) continue;

    let idx = item.getAttribute(args.idxAttr);
    if (idx === null) {
      idx = String(counter++);
      item.setAttribute(args.idxAttr, idx);
    }
    // The post itself is usually the outermost [role="article"] inside the feed item;
    // articles nested inside it are comments, whose content must be skipped.
    const postRoot = item.matches('[role="article"]') ? item : (item.querySelector('[role="article"]') ?? item);
    const own = (el: Element) => {
      const article = el.closest('[role="article"]');
      return !article || article === postRoot || !postRoot.contains(article);
    };
    const text = (el: Element) => ((el as HTMLElement).innerText ?? '').trim();

    const links = Array.from(item.querySelectorAll('a[href]'))
      .filter(own)
      .slice(0, 120)
      .map((a) => ({
        href: (a as HTMLAnchorElement).href,
        text: text(a).slice(0, 200),
        ariaLabel: a.getAttribute('aria-label'),
        inHeading: a.closest('h2, h3, h4, strong') !== null,
      }));

    let messageText: string | null = null;
    for (const selector of args.messageSelectors) {
      const el = Array.from(item.querySelectorAll(selector)).find(own);
      if (el) {
        messageText = text(el);
        break;
      }
    }

    const textBlocks = Array.from(item.querySelectorAll('div[dir="auto"], span[dir="auto"]'))
      .filter(own)
      .filter((el) => {
        const parent = el.parentElement?.closest('[dir="auto"]');
        return !parent || !item.contains(parent);
      })
      .map((el) => text(el).slice(0, 10_000))
      .filter((t) => t.length > 0)
      .slice(0, 40);

    const headings = Array.from(item.querySelectorAll('h2, h3, h4'))
      .filter(own)
      .map((el) => text(el).slice(0, 300))
      .filter((t) => t.length > 0);

    const timeHints = [
      ...Array.from(item.querySelectorAll('abbr[data-utime]')).map((el) => el.getAttribute('data-utime') ?? ''),
      ...Array.from(item.querySelectorAll('time[datetime]')).map((el) => el.getAttribute('datetime') ?? ''),
    ].filter((t) => t.length > 0);

    results.push({ idx: Number(idx), links, messageText, textBlocks, headings, timeHints, textLength: fullText.length });
  }
  root.setAttribute('data-crawler-counter', String(counter));
  return results;
}

/** Runs inside the page: returns the JSON <script> blobs that contain posts. */
function collectEmbeddedJson(): string[] {
  return Array.from(document.querySelectorAll('script[type="application/json"]'))
    .map((script) => script.textContent ?? '')
    .filter((text) => text.includes('"post_id"'));
}

export function buildGroupUrl(group: GroupRef, config: CrawlerConfig): string {
  return config.feedSort === 'chronological' ? `${group.url}?sorting_setting=CHRONOLOGICAL` : group.url;
}

class GroupCrawler {
  private readonly pendingPayloads: Promise<string | null>[] = [];
  private readonly idAttempts = new Map<number, number>();
  private readonly stats: CrawlStats = {
    scrolls: 0,
    domItemsSeen: 0,
    domItemsWithoutId: 0,
    jsonStoriesSeen: 0,
    duplicatesSkipped: 0,
    foreignPostsSkipped: 0,
    sharedPostsSkipped: 0,
    linkPostsSkipped: 0,
    duplicateContentSkipped: 0,
    stopReason: 'not_started',
  };
  private readonly page: Page;

  constructor(
    private readonly session: BrowserSession,
    private readonly group: GroupRef,
    private readonly config: CrawlerConfig,
    private readonly store: PostStore,
    private readonly deadline: number,
  ) {
    this.page = session.page;
  }

  async run(): Promise<CrawlResult> {
    this.page.on('response', (response) => this.onResponse(response));
    await this.open();
    await this.resolveGroupId();
    await this.ingestEmbeddedJson();
    await this.scrollLoop();
    await this.drainPayloads();

    this.stats.duplicatesSkipped = this.store.duplicates;
    this.stats.foreignPostsSkipped = this.store.foreign;
    this.stats.sharedPostsSkipped = this.store.skipped('shared');
    this.stats.linkPostsSkipped = this.store.skipped('link');
    this.stats.duplicateContentSkipped = this.store.skipped('duplicate_content');
    const posts = this.store.toPosts(this.config.maxPosts);
    logger.info('Crawl finished', { ...this.stats, posts: posts.length });
    return { groupId: this.store.groupId, posts, stats: { ...this.stats } };
  }

  private onResponse(response: Response): void {
    if (!response.url().includes('/api/graphql') || response.request().method() !== 'POST') return;
    this.pendingPayloads.push(
      response.text().catch((error) => {
        logger.debug('Could not read GraphQL response body', { error: errorMessage(error) });
        return null;
      }),
    );
  }

  private async open(): Promise<void> {
    const url = buildGroupUrl(this.group, this.config);
    logger.info('Opening group', { url: redactUrl(url), loggedIn: this.session.hasSession });

    await withRetry(
      async () => {
        const response = await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.config.navTimeoutMs });
        const status = response?.status() ?? 0;
        if (status === 404) throw new GroupUnavailableError(`Group page returned HTTP 404 (${redactUrl(url)})`);
        if (status >= 500) throw new Error(`net::ERR_HTTP_${status} Facebook returned HTTP ${status}`);
      },
      {
        attempts: this.config.navRetries,
        baseDelayMs: 2_000,
        label: 'Opening group page',
        isRetryable: (error) => !(error instanceof CrawlerError) && isNetworkError(error),
      },
    ).catch((error) => {
      if (error instanceof CrawlerError) throw error;
      throw new CrawlerError('NAVIGATION_FAILED', `Could not open the group page: ${errorMessage(error).split('\n')[0]}`);
    });

    await assertNotBlocked(this.page, this.session);
    try {
      await this.page.waitForSelector(SELECTORS.feed, { timeout: Math.min(FEED_WAIT_MS, this.timeLeft()) });
    } catch {
      await diagnoseMissingFeed(this.page, this.session);
    }
    logger.info('Group feed is visible', { url: redactUrl(this.page.url()) });
  }

  private async resolveGroupId(): Promise<void> {
    if (this.group.isNumeric) return;
    const html = await this.page.content();
    const id = extractGroupIdFromHtml(html);
    if (id) {
      this.store.setNumericGroupId(id);
      logger.info('Resolved numeric group ID', { slug: this.group.key, groupId: id });
    } else {
      logger.warn('Could not resolve the numeric group ID; using the group name in post IDs', { slug: this.group.key });
    }
  }

  private async ingestEmbeddedJson(): Promise<void> {
    const blobs = await this.page.evaluate(collectEmbeddedJson).catch((error) => {
      logger.warn('Could not read embedded JSON', { error: errorMessage(error) });
      return [] as string[];
    });
    const before = this.store.seen;
    for (const blob of blobs) this.addJsonText(blob);
    logger.debug('Embedded JSON processed', { blobs: blobs.length, newPosts: this.store.seen - before });
  }

  private addJsonText(text: string): void {
    let candidates;
    try {
      candidates = extractStoriesFromText(text);
    } catch (error) {
      logger.debug('Failed to extract stories from JSON', { error: errorMessage(error) });
      return;
    }
    for (const candidate of candidates) {
      this.stats.jsonStoriesSeen++;
      this.store.add(candidate);
    }
  }

  private async drainPayloads(): Promise<void> {
    const payloads = this.pendingPayloads.splice(0);
    for (const text of await Promise.all(payloads)) {
      if (text) this.addJsonText(text);
    }
  }

  private async collectDom(): Promise<void> {
    const snapshots = await this.page.evaluate(snapshotFeedItems, {
      itemSelectors: SELECTORS.feedItems,
      messageSelectors: SELECTORS.messageBlocks,
      idxAttr: CRAWLER_ATTRS.index,
      doneAttr: CRAWLER_ATTRS.done,
      minText: MIN_ITEM_TEXT,
    });

    const parser = new FacebookPostParser({ groupKeys: this.store.groupKeys, numericGroupId: this.store.numericId });
    const done: number[] = [];
    const nudge: number[] = [];

    for (const snapshot of snapshots) {
      const candidate = parser.parse(snapshot);
      if (candidate) {
        logger.debug('DOM post parsed', {
          postId: candidate.postId,
          author: candidate.authorName,
          postedAt: candidate.postedAt,
          content: candidate.content?.slice(0, 60) ?? null,
        });
        this.stats.domItemsSeen++;
        this.store.add(candidate);
        done.push(snapshot.idx);
        continue;
      }
      const attempts = (this.idAttempts.get(snapshot.idx) ?? 0) + 1;
      this.idAttempts.set(snapshot.idx, attempts);
      if (attempts >= MAX_ID_ATTEMPTS) {
        this.stats.domItemsSeen++;
        this.stats.domItemsWithoutId++;
        done.push(snapshot.idx);
      } else {
        nudge.push(snapshot.idx);
      }
    }

    await this.markDone(done);
    await this.nudgeLazyLinks(nudge);
  }

  private async markDone(indexes: number[]): Promise<void> {
    if (indexes.length === 0) return;
    await this.page.evaluate(
      ({ indexes, idxAttr, doneAttr }) => {
        for (const idx of indexes) document.querySelector(`[${idxAttr}="${idx}"]`)?.setAttribute(doneAttr, '1');
      },
      { indexes, idxAttr: CRAWLER_ATTRS.index, doneAttr: CRAWLER_ATTRS.done },
    );
  }

  /**
   * Facebook fills in the real href of timestamp links on hover/focus. Dispatching
   * those events (without moving the viewport) lets the next snapshot read the ID.
   */
  private async nudgeLazyLinks(indexes: number[]): Promise<void> {
    for (const idx of indexes.slice(0, 15)) {
      const selector = SELECTORS.lazyLinks.map((s) => `[${CRAWLER_ATTRS.index}="${idx}"] ${s}`).join(', ');
      const links = this.page.locator(selector);
      const count = Math.min(await links.count().catch(() => 0), 3);
      for (let i = 0; i < count; i++) {
        await links.nth(i).dispatchEvent('mouseover', undefined, { timeout: 1_000 }).catch(() => undefined);
        await links.nth(i).dispatchEvent('focusin', undefined, { timeout: 1_000 }).catch(() => undefined);
      }
    }
  }

  private async scrollLoop(): Promise<void> {
    let stalled = 0;
    let lastSize = -1;
    await this.page.mouse.move(640, 450);

    for (let round = 0; ; round++) {
      await this.drainPayloads();
      await this.collectDom();
      await this.drainPayloads();
      logger.info('Collected', { round, scrolls: this.stats.scrolls, posts: this.store.size, seen: this.store.seen });

      if (this.store.size >= this.config.maxPosts) return this.stop('max_posts');

      await assertNotBlocked(this.page, this.session);
      if (await hasLoginWall(this.page)) {
        if (this.store.seen === 0) {
          throw new LoginRequiredError('Facebook shows a login dialog over the group before any post could be read');
        }
        logger.warn('Facebook shows a login dialog; stopping (the crawler does not dismiss it)');
        return this.stop('login_wall');
      }

      // Stall detection counts every post seen: a stretch of filtered-out posts is progress.
      stalled = this.store.seen === lastSize ? stalled + 1 : 0;
      lastSize = this.store.seen;
      if (stalled >= this.config.stallScrolls) return this.stop('no_new_posts');
      if (this.stats.scrolls >= this.config.maxScrolls) return this.stop('max_scrolls');
      if (this.timeLeft() < this.config.scrollDelayMs + 5_000) return this.stop('deadline');

      await this.scrollOnce();
    }
  }

  private async scrollOnce(): Promise<void> {
    const before = await this.page.evaluate(() => window.scrollY);
    await this.page.mouse.wheel(0, 1800);
    await sleep(300);
    const after = await this.page.evaluate(() => window.scrollY);
    if (after <= before) {
      await this.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    }
    this.stats.scrolls++;
    const jitter = Math.floor(Math.random() * 1000);
    await sleep(Math.min(this.config.scrollDelayMs + jitter, Math.max(0, this.timeLeft() - 5_000)));
  }

  private stop(reason: string): void {
    this.stats.stopReason = reason;
    logger.info('Stopping scroll loop', { reason, scrolls: this.stats.scrolls, posts: this.store.size });
  }

  private timeLeft(): number {
    return Math.max(0, this.deadline - Date.now());
  }
}

/** Opens the group and collects visible posts within the configured limits. */
export async function crawlGroup(
  session: BrowserSession,
  group: GroupRef,
  config: CrawlerConfig,
  store: PostStore,
): Promise<CrawlResult> {
  const deadline = Date.now() + config.crawlTimeoutMs;
  return new GroupCrawler(session, group, config, store, deadline).run();
}
