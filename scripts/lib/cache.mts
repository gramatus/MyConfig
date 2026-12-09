// Keeps what the GitHub scripts download as JSON under ~/.cache/myconfig-github, so a second run starts at once.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const GITHUB_CACHE_DIR = join(
  process.env.XDG_CACHE_HOME || join(homedir(), '.cache'),
  'myconfig-github',
);

export type Cached<T> = { fetchedAt: string; data: T };

const cachePath = (key: string) => join(GITHUB_CACHE_DIR, `${key}.json`);

const readCache = async <T,>(key: string) => {
  try {
    return JSON.parse(await readFile(cachePath(key), 'utf8')) as Cached<T>;
  } catch {
    return undefined;
  }
};

/** Returns the cached copy of `key` where `isFresh` accepts its fetch time, and otherwise undefined. */
export const readFreshCache = async <T,>(
  key: string,
  isFresh: (fetchedAt: Date) => boolean,
) => {
  const cached = await readCache<T>(key);
  return cached && isFresh(new Date(cached.fetchedAt)) ? cached : undefined;
};

export const writeCache = async <T,>(key: string, cached: Cached<T>) => {
  await mkdir(GITHUB_CACHE_DIR, { recursive: true });
  const partialPath = `${cachePath(key)}.${process.pid}.partial`;
  await writeFile(partialPath, JSON.stringify(cached));
  await rename(partialPath, cachePath(key));
};

export type CacheUse = {
  refresh?: boolean;
  /** Decides whether a cached copy can stand in for a fresh fetch. */
  isFresh: (fetchedAt: Date) => boolean;
};

/** Returns the cached copy of `key` where it is still fresh, and otherwise fetches, caches and returns a new one. */
export const cachedFetch = async <T,>(
  key: string,
  fetch: () => Promise<T>,
  { refresh = false, isFresh }: CacheUse,
): Promise<Cached<T>> => {
  const cached = refresh ? undefined : await readFreshCache<T>(key, isFresh);
  if (cached) {
    return cached;
  }

  const fetched = { fetchedAt: new Date().toISOString(), data: await fetch() };
  await writeCache(key, fetched);
  return fetched;
};

/** Says how long ago `fetchedAt` was, such as `just now`, `12 min ago` or `3 h ago`. */
export const fetchedAgo = (fetchedAt: string) => {
  const minutes = Math.floor((Date.now() - Date.parse(fetchedAt)) / 60_000);
  if (minutes < 1) {
    return 'just now';
  }
  return minutes < 60
    ? `${minutes} min ago`
    : `${Math.floor(minutes / 60)} h ago`;
};
