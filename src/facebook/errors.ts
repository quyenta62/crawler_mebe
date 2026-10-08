export type CrawlerErrorCode =
  | 'INVALID_INPUT'
  | 'LOGIN_REQUIRED'
  | 'CHECKPOINT'
  | 'GROUP_UNAVAILABLE'
  | 'TIMEOUT'
  | 'NAVIGATION_FAILED'
  | 'NO_POSTS';

const EXIT_CODES: Record<CrawlerErrorCode, number> = {
  INVALID_INPUT: 2,
  LOGIN_REQUIRED: 3,
  CHECKPOINT: 4,
  GROUP_UNAVAILABLE: 5,
  TIMEOUT: 6,
  NAVIGATION_FAILED: 1,
  NO_POSTS: 1,
};

export class CrawlerError extends Error {
  constructor(
    readonly code: CrawlerErrorCode,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = new.target.name;
  }

  get exitCode(): number {
    return EXIT_CODES[this.code];
  }
}

export class InvalidInputError extends CrawlerError {
  constructor(message: string, hint?: string) {
    super('INVALID_INPUT', message, hint);
  }
}

export class LoginRequiredError extends CrawlerError {
  constructor(message: string) {
    super('LOGIN_REQUIRED', message, 'Run `npm run login` to create or refresh the Facebook session.');
  }
}

export class CheckpointError extends CrawlerError {
  constructor(message: string) {
    super(
      'CHECKPOINT',
      message,
      'Resolve the security check manually in a normal browser, then run `npm run login` again. ' +
        'The crawler does not bypass checkpoints or CAPTCHAs.',
    );
  }
}

export class GroupUnavailableError extends CrawlerError {
  constructor(message: string) {
    super(
      'GROUP_UNAVAILABLE',
      message,
      'Check the group ID/URL, and that the logged-in account can see this group.',
    );
  }
}

export class CrawlTimeoutError extends CrawlerError {
  constructor(timeoutMs: number) {
    super('TIMEOUT', `Crawl exceeded CRAWL_TIMEOUT_MS (${timeoutMs} ms)`, 'Increase CRAWL_TIMEOUT_MS or lower MAX_SCROLLS.');
  }
}
