import fs from 'node:fs/promises';

/** True when something exists at `filePath` (file or folder). */
export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** The first of `paths` that exists, or null. */
export async function findFirstExisting(...paths: string[]): Promise<string | null> {
  for (const candidate of paths) {
    if (await fileExists(candidate)) return candidate;
  }
  return null;
}
