#!/usr/bin/env node
// Installs the agent harness from a downloaded zip, for machines that hold no token for its GitHub.
// Usage: harness-zip [zip]   (run from a consumer repo's root; defaults to harness.zip in this dotfiles repo)

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { done, failed, warn } from './lib/run-log.mts';

const USAGE = `Usage: harness-zip [zip]

Unpacks the harness zip into <repo>/.agent-harness as a local snapshot commit,
then runs its linker with --no-pull. Without an argument it uses harness.zip
from the dotfiles repo, and does nothing when that file is absent.`;

const HARNESS_DIR = '.agent-harness';
const BRANCH = 'main';
const IDENTITY = [
  '-c',
  'user.name=harness-zip',
  '-c',
  'user.email=harness-zip@localhost',
  '-c',
  'commit.gpgsign=false',
];

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: { help: { type: 'boolean', short: 'h' } },
});
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

const run = (command: string, args: string[], cwd: string) =>
  execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const git = (args: string[], cwd: string) => run('git', args, cwd);

const succeeds = (args: string[], cwd: string) => {
  try {
    git(args, cwd);
    return true;
  } catch {
    return false;
  }
};

const dotfilesRoot = dirname(
  dirname(realpathSync(fileURLToPath(import.meta.url))),
);
const zip = resolve(positionals[0] ?? join(dotfilesRoot, 'harness.zip'));
if (!existsSync(zip)) {
  if (positionals[0]) {
    failed(`No zip at ${zip}`);
    process.exit(1);
  }
  console.log(`No ${zip}, nothing to install.`);
  process.exit(0);
}

const repoRoot = git(['rev-parse', '--show-toplevel'], process.cwd());
const harness = join(repoRoot, HARNESS_DIR);

/** Refuses a real clone, so a work machine's checkout is never overwritten by a zip. */
function prepareCheckout() {
  if (!existsSync(join(harness, '.git'))) {
    mkdirSync(harness, { recursive: true });
    git(['init', '-q', '-b', BRANCH], harness);
    return;
  }
  if (git(['for-each-ref', '--count=1', 'refs/remotes/'], harness) !== '') {
    throw new Error(
      `${harness} has remote-tracking refs, so it is a real clone — update it with git pull instead.`,
    );
  }
  if (!succeeds(['rev-parse', '--verify', '-q', 'HEAD'], harness)) {
    git(['symbolic-ref', 'HEAD', `refs/heads/${BRANCH}`], harness);
    return;
  }
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], harness);
  if (branch !== BRANCH)
    throw new Error(`${harness} is on '${branch}', expected '${BRANCH}'.`);
  if (git(['status', '--porcelain', '--untracked-files=no'], harness) !== '') {
    throw new Error(
      `${harness} has uncommitted changes to tracked files — commit or discard them first.`,
    );
  }
}

/** Unpacks into a fresh folder and returns the single top-level directory GitHub puts in its zips. */
function extract(target: string) {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  run('unzip', ['-q', zip, '-d', target], repoRoot);
  const entries = readdirSync(target, { withFileTypes: true });
  if (entries.length !== 1 || !entries[0].isDirectory()) {
    throw new Error(
      `${zip} should hold one top-level folder, found ${entries.length} entries.`,
    );
  }
  const root = join(target, entries[0].name);
  if (!existsSync(join(root, 'scripts', 'link-harness.mjs'))) {
    throw new Error(
      `${zip} does not look like the harness: scripts/link-harness.mjs is missing.`,
    );
  }
  return root;
}

/** Commits the unpacked tree on top of the checkout's history; returns the commit it replaced, or null on the first run. */
function snapshot(unpacked: string) {
  const viaZip = ['--git-dir', join(harness, '.git'), '--work-tree', unpacked];
  const previous = succeeds(['rev-parse', '--verify', '-q', 'HEAD'], harness)
    ? git(['rev-parse', 'HEAD'], harness)
    : null;
  git([...viaZip, 'add', '-A'], repoRoot);
  if (previous && succeeds(['diff', '--cached', '--quiet', 'HEAD'], harness))
    return { changed: false, previous };
  const upstream = run('unzip', ['-z', zip], repoRoot).match(
    /\b[0-9a-f]{40}\b/,
  )?.[0];
  const message = `snapshot from ${zip.split('/').at(-1)}${upstream ? `\n\nUpstream commit: ${upstream}` : ''}`;
  git([...IDENTITY, 'commit', '-q', '--no-verify', '-m', message], harness);
  return { changed: true, previous };
}

/** Brings the real working tree to the snapshot, removing only files an earlier snapshot held. */
function syncWorkingTree(previous: string | null) {
  git(['reset', '-q', '--hard', 'HEAD'], harness);
  if (previous) {
    const removed = git(
      [
        'diff',
        '--name-only',
        '--no-renames',
        '--diff-filter=D',
        previous,
        'HEAD',
      ],
      harness,
    );
    for (const path of removed.split('\n').filter(Boolean)) {
      rmSync(join(harness, path), { force: true });
      console.log(`Removed ${path}`);
    }
    return;
  }
  const leftovers = git(
    ['ls-files', '--others', '--exclude-standard', '--directory'],
    harness,
  );
  if (leftovers !== '') {
    warn(
      `Files the zip does not hold are left in place, so check and delete them yourself:\n${leftovers}`,
    );
  }
}

/** Origin exists only while the linker runs: it needs the URL for agent-harness.sh, and editors that see it ask for SSO. */
function addOrigin() {
  removeOrigin();
  const bootstrap = readFileSync(
    join(harness, 'managed', 'agent-harness.sh'),
    'utf8',
  );
  const url = bootstrap.match(/^harness_url="([^"]+)"$/m)?.[1];
  if (!url) {
    warn(
      'No harness_url in managed/agent-harness.sh, so origin is left unset.',
    );
    return;
  }
  git(['remote', 'add', 'origin', url], harness);
}

function removeOrigin() {
  if (succeeds(['remote', 'get-url', 'origin'], harness)) {
    git(['remote', 'remove', 'origin'], harness);
  }
}

const scratch = join(repoRoot, '.agent-context', '.tmp', 'harness-zip');
try {
  prepareCheckout();
  const { changed, previous } = snapshot(extract(scratch));
  if (changed) syncWorkingTree(previous);
  done(
    changed
      ? `Installed ${zip} into ${harness}`
      : `${harness} already matches ${zip}`,
  );
} catch (error) {
  failed((error as Error).message);
  process.exit(1);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

const linker = join(harness, 'scripts', 'link-harness.mjs');
try {
  addOrigin();
  execFileSync('node', [linker, '--no-pull'], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
} catch {
  process.exitCode = 1;
} finally {
  removeOrigin();
}
