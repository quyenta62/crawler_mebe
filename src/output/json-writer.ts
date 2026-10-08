import fs from 'node:fs/promises';
import path from 'node:path';
import { FacebookPost } from '../facebook/types';

/** Writes posts as a JSON array; written to a temp file first so a crash never leaves half a file. */
export async function writePostsJson(filePath: string, posts: FacebookPost[]): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  await fs.writeFile(tmpPath, `${JSON.stringify(posts, null, 2)}\n`, 'utf8');
  await fs.rename(tmpPath, filePath);
}
