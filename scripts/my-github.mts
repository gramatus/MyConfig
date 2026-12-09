#!/usr/bin/env node
// Browses your GitHub work full-screen: open PRs, review requests and what you did on a given day.
// Usage: my-github [-r | --refresh]

import { parseArgs } from 'node:util';

import { browseGitHub } from './lib/github-browser.mts';
import { failed } from './lib/run-log.mts';

const USAGE = `Usage: my-github [-r | --refresh]

  -r, --refresh  fetch from GitHub even where the cache is still fresh

my-prs and gh-activity open the same browser at their own view, and print with --print.`;

const { values: options } = parseArgs({
  options: {
    refresh: { type: 'boolean', short: 'r' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

try {
  await browseGitHub({ view: 'home' }, { refresh: Boolean(options.refresh) });
} catch (error) {
  failed((error as Error).message);
  process.exit(1);
}
