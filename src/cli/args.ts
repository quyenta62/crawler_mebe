import { ConfigOverrides } from '../config/config';
import { InvalidInputError } from '../facebook/errors';
import { GroupRef } from '../facebook/types';

export const USAGE = `Usage: npm run crawl -- <group-id | group-url> [options]

Examples:
  npm run crawl -- 123456789
  npm run crawl -- https://www.facebook.com/groups/123456789
  npm run crawl -- https://www.facebook.com/groups/some-group-name/ --max-posts 50

Options:
  --max-posts <n>     Maximum posts to collect (1-200, default MAX_POSTS or 30)
  --max-scrolls <n>   Maximum scrolls (0-100, default MAX_SCROLLS or 15)
  --timeout <ms>      Overall crawl timeout (default CRAWL_TIMEOUT_MS or 180000)
  --output <file>     JSON output path (default OUTPUT_PATH or output/posts.json)
  --headless          Run the browser headless
  --headed            Show the browser window
  -h, --help          Show this help`;

export interface CliArgs {
  group: GroupRef | null;
  overrides: ConfigOverrides;
  help: boolean;
}

const FACEBOOK_HOSTS = new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'mbasic.facebook.com']);
const SLUG_PATTERN = /^[A-Za-z0-9._-]{2,100}$/;

function groupRefFromKey(key: string): GroupRef {
  return {
    key,
    isNumeric: /^\d+$/.test(key),
    url: `https://www.facebook.com/groups/${encodeURIComponent(key)}/`,
  };
}

/** Accepts a numeric group ID or a facebook.com/groups/<id-or-slug> URL. */
export function parseGroupInput(input: string): GroupRef {
  const value = input.trim();
  if (/^\d{5,25}$/.test(value)) return groupRefFromKey(value);

  const looksLikeUrl = /^(https?:\/\/)?([a-z]+\.)?facebook\.com\//i.test(value);
  if (!looksLikeUrl) {
    throw new InvalidInputError(`"${input}" is neither a numeric group ID nor a Facebook group URL`, USAGE);
  }

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    throw new InvalidInputError(`"${input}" is not a valid URL`, USAGE);
  }
  if (!FACEBOOK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new InvalidInputError(`"${url.hostname}" is not a Facebook host`, USAGE);
  }
  const match = url.pathname.match(/^\/groups\/([^/]+)/);
  if (!match) {
    throw new InvalidInputError(`URL must look like https://www.facebook.com/groups/<id-or-name> (got "${input}")`, USAGE);
  }
  const key = decodeURIComponent(match[1]);
  if (!SLUG_PATTERN.test(key)) {
    throw new InvalidInputError(`"${key}" is not a valid group ID or name`, USAGE);
  }
  return groupRefFromKey(key);
}

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new InvalidInputError(`${flag} requires a value`, USAGE);
  }
  return value;
}

function parseNumberFlag(value: string, flag: string): number {
  const number = Number(value);
  if (!Number.isInteger(number)) throw new InvalidInputError(`${flag} must be an integer (got "${value}")`, USAGE);
  return number;
}

export function parseArgs(argv: string[]): CliArgs {
  const overrides: ConfigOverrides = {};
  const positional: string[] = [];
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '-h':
      case '--help':
        help = true;
        break;
      case '--headless':
        overrides.headless = true;
        break;
      case '--headed':
        overrides.headless = false;
        break;
      case '--max-posts':
        overrides.maxPosts = parseNumberFlag(requireValue(argv, i++, arg), arg);
        break;
      case '--max-scrolls':
        overrides.maxScrolls = parseNumberFlag(requireValue(argv, i++, arg), arg);
        break;
      case '--timeout':
        overrides.crawlTimeoutMs = parseNumberFlag(requireValue(argv, i++, arg), arg);
        break;
      case '--output':
        overrides.outputPath = requireValue(argv, i++, arg);
        break;
      default:
        if (arg.startsWith('-')) throw new InvalidInputError(`Unknown option ${arg}`, USAGE);
        positional.push(arg);
    }
  }

  if (help) return { group: null, overrides, help };
  if (positional.length !== 1) {
    throw new InvalidInputError(
      positional.length === 0 ? 'Missing group ID or URL' : 'Expected exactly one group ID or URL',
      USAGE,
    );
  }
  return { group: parseGroupInput(positional[0]), overrides, help };
}
