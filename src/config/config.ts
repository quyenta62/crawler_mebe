import path from 'node:path';
import dotenv from 'dotenv';
import { InvalidInputError } from '../facebook/errors';
import { isLogLevel, LogLevel } from '../utils/logger';

dotenv.config({ quiet: true });

export type FeedSort = 'chronological' | 'default';

export interface CrawlerConfig {
  headless: boolean;
  maxPosts: number;
  maxScrolls: number;
  stallScrolls: number;
  scrollDelayMs: number;
  navTimeoutMs: number;
  navRetries: number;
  crawlTimeoutMs: number;
  loginTimeoutMs: number;
  feedSort: FeedSort;
  storageStatePath: string;
  outputPath: string;
  debugDir: string;
  locale: string;
  timezone: string;
  logLevel: LogLevel;
}

/** Values the CLI may override; undefined means "use .env / default". */
export type ConfigOverrides = Partial<Pick<CrawlerConfig, 'headless' | 'maxPosts' | 'maxScrolls' | 'outputPath' | 'crawlTimeoutMs'>>;

interface IntRule {
  env: string;
  fallback: number;
  min: number;
  max: number;
}

const RULES = {
  maxPosts: { env: 'MAX_POSTS', fallback: 30, min: 1, max: 200 },
  maxScrolls: { env: 'MAX_SCROLLS', fallback: 15, min: 0, max: 100 },
  stallScrolls: { env: 'STALL_SCROLLS', fallback: 3, min: 1, max: 20 },
  scrollDelayMs: { env: 'SCROLL_DELAY_MS', fallback: 2500, min: 500, max: 30_000 },
  navTimeoutMs: { env: 'NAV_TIMEOUT_MS', fallback: 45_000, min: 5_000, max: 180_000 },
  navRetries: { env: 'NAV_RETRIES', fallback: 3, min: 1, max: 5 },
  crawlTimeoutMs: { env: 'CRAWL_TIMEOUT_MS', fallback: 180_000, min: 10_000, max: 1_800_000 },
  loginTimeoutMs: { env: 'LOGIN_TIMEOUT_MS', fallback: 300_000, min: 30_000, max: 1_800_000 },
} satisfies Record<string, IntRule>;

export function checkInt(name: string, raw: string | number, min: number, max: number): number {
  const value = typeof raw === 'number' ? raw : Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new InvalidInputError(`${name} must be an integer between ${min} and ${max} (got "${raw}")`);
  }
  return value;
}

function readInt(rule: IntRule): number {
  const raw = process.env[rule.env];
  if (raw === undefined || raw.trim() === '') return rule.fallback;
  return checkInt(rule.env, raw, rule.min, rule.max);
}

function readBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === '') return fallback;
  if (['true', '1', 'yes'].includes(raw)) return true;
  if (['false', '0', 'no'].includes(raw)) return false;
  throw new InvalidInputError(`${name} must be true or false (got "${raw}")`);
}

function readString(name: string, fallback: string): string {
  const raw = process.env[name]?.trim();
  return raw ? raw : fallback;
}

export function loadConfig(overrides: ConfigOverrides = {}): CrawlerConfig {
  const feedSort = readString('FEED_SORT', 'chronological');
  if (feedSort !== 'chronological' && feedSort !== 'default') {
    throw new InvalidInputError(`FEED_SORT must be "chronological" or "default" (got "${feedSort}")`);
  }
  const logLevel = readString('LOG_LEVEL', 'info');
  if (!isLogLevel(logLevel)) {
    throw new InvalidInputError(`LOG_LEVEL must be debug, info, warn or error (got "${logLevel}")`);
  }

  const config: CrawlerConfig = {
    headless: readBool('HEADLESS', false),
    maxPosts: readInt(RULES.maxPosts),
    maxScrolls: readInt(RULES.maxScrolls),
    stallScrolls: readInt(RULES.stallScrolls),
    scrollDelayMs: readInt(RULES.scrollDelayMs),
    navTimeoutMs: readInt(RULES.navTimeoutMs),
    navRetries: readInt(RULES.navRetries),
    crawlTimeoutMs: readInt(RULES.crawlTimeoutMs),
    loginTimeoutMs: readInt(RULES.loginTimeoutMs),
    feedSort,
    storageStatePath: path.resolve(readString('STORAGE_STATE_PATH', 'storage/facebook-state.json')),
    outputPath: path.resolve(readString('OUTPUT_PATH', 'output/posts.json')),
    debugDir: path.resolve(readString('DEBUG_DIR', 'output/debug')),
    locale: readString('LOCALE', 'vi-VN'),
    timezone: readString('TIMEZONE', 'Asia/Ho_Chi_Minh'),
    logLevel,
  };

  if (overrides.headless !== undefined) config.headless = overrides.headless;
  if (overrides.maxPosts !== undefined) {
    config.maxPosts = checkInt('--max-posts', overrides.maxPosts, RULES.maxPosts.min, RULES.maxPosts.max);
  }
  if (overrides.maxScrolls !== undefined) {
    config.maxScrolls = checkInt('--max-scrolls', overrides.maxScrolls, RULES.maxScrolls.min, RULES.maxScrolls.max);
  }
  if (overrides.crawlTimeoutMs !== undefined) {
    config.crawlTimeoutMs = checkInt(
      '--timeout',
      overrides.crawlTimeoutMs,
      RULES.crawlTimeoutMs.min,
      RULES.crawlTimeoutMs.max,
    );
  }
  if (overrides.outputPath !== undefined) config.outputPath = path.resolve(overrides.outputPath);
  return config;
}
