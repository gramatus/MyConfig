// Runs the gh CLI for the GitHub scripts, and names repositories the way they print them.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { HOME_ORG } from './github-settings.mts';

const GH_ATTEMPTS = 3;

const runGhOnce = async (args: string[]) => {
  try {
    const { stdout } = await promisify(execFile)('gh', args, {
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(
      `gh ${args.slice(0, 2).join(' ')} failed${stderr ? `: ${stderr}` : ''}`,
    );
  }
};

const isRateLimited = (error: unknown) =>
  error instanceof Error && /rate limit/i.test(error.message);

/** Runs gh, and tries again where GitHub answers a large query with a 502 or an HTML error page, but never past a rate limit. */
export const runGh = async (args: string[]) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await runGhOnce(args);
    } catch (error) {
      if (isRateLimited(error)) {
        throw new Error(
          'GitHub refused further requests for now (rate limit). Wait a few minutes and try again; what was already fetched is cached.',
          { cause: error },
        );
      }
      if (attempt >= GH_ATTEMPTS) {
        throw error;
      }
    }
  }
};

export const ghJson = async <T,>(args: string[]) =>
  JSON.parse(await runGh(args)) as T;

export const ghJsonLines = async <T,>(args: string[]) =>
  (await runGh(args))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);

export const fetchViewerLogin = () => runGh(['api', 'user', '--jq', '.login']);

/** Returns `owner/name`, or just `name` for a repository in the home organisation. */
export const repoLabel = (nameWithOwner: string) => {
  const [owner, name] = nameWithOwner.split('/');
  return owner === HOME_ORG ? name : nameWithOwner;
};
