import fs from 'node:fs/promises';
import path from 'node:path';
import { Page } from 'playwright';
import { logger } from '../utils/logger';
import { errorMessage } from '../utils/retry';

/**
 * Saves a screenshot and the HTML of the page to help fix selectors or diagnose
 * blocks. The files may contain personal data and live in the gitignored output/.
 */
export async function saveDebugDump(page: Page | undefined, dir: string, label: string): Promise<void> {
  if (!page || page.isClosed()) return;
  try {
    await fs.mkdir(dir, { recursive: true });
    const base = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${label}`);
    await page.screenshot({ path: `${base}.png`, timeout: 10_000 });
    await fs.writeFile(`${base}.html`, await page.content(), 'utf8');
    logger.info('Saved debug dump', { screenshot: path.relative(process.cwd(), `${base}.png`), html: path.relative(process.cwd(), `${base}.html`) });
  } catch (error) {
    logger.warn('Could not save debug dump', { error: errorMessage(error) });
  }
}
