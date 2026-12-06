#!/usr/bin/env node
// Drives a stack-plan rebase for the rebase-resolve skill: one subcommand per step the agent may take.
// Usage: rebase.mts export|mode|preview|start|status|continue|abort|verify|compare|git [args]; ../SKILL.md says when to run each.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CONFLICT_MARKER = /^(<{7} |>{7} |\|{7} |={7}$)/m;

const fail = (message: string): never => {
  console.error(`✗ ${message}`);
  process.exit(1);
};

const readGit = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });

/** Like readGit, but empty where git fails, as `config --get` does for an unset key. */
const readGitQuiet = (...args: string[]) => {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
};

/** Runs a program with its output on the terminal, echoing it first, and returns its exit status. */
const run = (program: string, args: string[], env: NodeJS.ProcessEnv = {}) => {
  console.error(`$ ${[program, ...args].join(' ')}`);
  return (
    spawnSync(program, args, {
      stdio: 'inherit',
      env: { ...process.env, ...env },
    }).status ?? 1
  );
};

const lines = (text: string) =>
  text.split('\n').filter((line) => line.trim() && !line.startsWith('#'));

/** Paths from a `-z` read, which git leaves unquoted however `core.quotePath` is set. */
const readPaths = (...args: string[]) =>
  readGit(...args, '-z')
    .split('\0')
    .filter(Boolean);

const rebaseDir = () => {
  const gitDir = readGit('rev-parse', '--absolute-git-dir').trim();
  return ['rebase-merge', 'rebase-apply']
    .map((name) => join(gitDir, name))
    .find(existsSync);
};

const requireRebase = () => rebaseDir() ?? fail('no rebase is in progress');

const unmergedPaths = () => readPaths('diff', '--name-only', '--diff-filter=U');

const hasMarkers = (path: string) =>
  existsSync(path) && CONFLICT_MARKER.test(readFileSync(path, 'utf8'));

const readIfPresent = (path: string) =>
  existsSync(path) ? readFileSync(path, 'utf8') : '';

/** Stage 2 is this position and stage 3 the commit being picked; a modify/delete lacks one of them and has no markers. */
const unmergedNote = (path: string) => {
  const stages = lines(readGit('ls-files', '-u', '--', path)).map(
    (line) => line.split(/\s+/)[2],
  );
  if (!stages.includes('2'))
    return '  (modify/delete: absent at this position, so the tree holds the picked version whole; recheck feasibility)';
  if (!stages.includes('3'))
    return '  (modify/delete: the commit deletes a file changed at this position)';
  if (hasMarkers(path)) return '';
  return '  (no markers: read git diff before continue, rerere may have replayed it)';
};

/** A plan stop's message, stored where stack-plan's save put it: branch config for `b:`, a note for `c:`. */
const stopMessage = (key: string) =>
  key.startsWith('b:')
    ? readGitQuiet('config', '--get', `branch.${key.slice(2)}.stackStop`)
    : readGitQuiet(
        'notes',
        '--ref=refs/notes/stackplan-stop',
        'show',
        key.slice(2),
      );

const stopLine = (key: string, message: string) => {
  if (message.startsWith('restack:'))
    return `restack stop:   ${key}: ${message}; yours, split HEAD per "At a restack stop"`;
  if (message.startsWith('agent:'))
    return `agent stop:     ${key}: ${message}; yours, make the change it names, commit it, then continue`;
  return `user stop:      ${key}: ${message}; planned for the user, hand over with its message, never continue past it`;
};

const status = () => {
  const dir = requireRebase();
  const done = lines(readIfPresent(join(dir, 'done')));
  const todo = lines(readIfPresent(join(dir, 'git-rebase-todo')));
  console.log(
    `pre-rebase tip: ${readIfPresent(join(dir, 'orig-head')).trim()}`,
  );
  console.log(`stopped at:     ${done.at(-1) ?? '(nothing picked yet)'}`);
  // A stop from the plan is a break right after stack-plan's _stop line.
  const stopKey = /\s_stop\s+'?([^']+)'?$/.exec(done.at(-2) ?? '')?.[1];
  if (done.at(-1) === 'break' && stopKey)
    console.log(stopLine(stopKey, stopMessage(stopKey)));
  console.log(
    `next:           ${todo[0] ?? '(nothing left)'}  (${todo.length} commands left)`,
  );
  for (const path of unmergedPaths())
    console.log(`unmerged:       ${path}${unmergedNote(path)}`);
};

const passThrough = (command: string) => (args: string[]) =>
  process.exit(run('stack-plan', [command, ...args]));

const start = (args: string[]) => {
  if (rebaseDir()) fail('a rebase is already in progress; run status');
  // stack-plan opens git's sequence editor to review the todo; `true` accepts it unread.
  const exitStatus = run('stack-plan', ['apply', '-f', ...args], {
    GIT_SEQUENCE_EDITOR: 'true',
    GIT_EDITOR: 'true',
  });
  if (rebaseDir()) return status();
  if (exitStatus !== 0)
    fail('stack-plan apply failed before the rebase started');
};

const continueRebase = (args: string[]) => {
  requireRebase();
  const messageFlag = args.indexOf('--message-file');
  const messageFile =
    messageFlag < 0
      ? undefined
      : (args[messageFlag + 1] ?? fail('--message-file needs a path'));
  const namedPaths = args.filter(
    (_, index) =>
      messageFlag < 0 || (index !== messageFlag && index !== messageFlag + 1),
  );
  const paths = [...new Set([...unmergedPaths(), ...namedPaths])];

  const marked = paths.filter(hasMarkers);
  if (marked.length) fail(`conflict markers remain in ${marked.join(', ')}`);
  const leftBehind = readPaths('diff', '--name-only').filter(
    (path) => !paths.includes(path),
  );
  if (leftBehind.length)
    fail(
      `unstaged changes outside the named paths: ${leftBehind.join(', ')}; name them to stage them`,
    );

  if (paths.length && run('git', ['add', '-A', '--', ...paths]) !== 0)
    fail('git add failed');
  if (messageFile && run('git', ['commit', '-F', messageFile]) !== 0)
    fail('git commit failed');
  const exitStatus = run('git', ['rebase', '--continue'], {
    GIT_EDITOR: 'true',
  });
  if (rebaseDir()) return status();
  if (exitStatus !== 0) fail('git rebase --continue failed');
  process.exit(run('stack-plan', ['verify']));
};

const abort = () => {
  requireRebase();
  process.exit(run('git', ['rebase', '--abort']));
};

const SNAPSHOT_REFS = 'refs/stackplan-snapshot';

const ALWAYS_REFUSED_VERBS = new Set(['push', 'pull', 'gc']);

const readRefs = (prefix: string) =>
  lines(readGit('for-each-ref', '--format=%(refname)', prefix));

/** The newest snapshot's branches by name, read from its refs; empty where no snapshot exists. */
const newestSnapshotBranches = () => {
  const stamps = readRefs(SNAPSHOT_REFS)
    .map((ref) => ref.slice(SNAPSHOT_REFS.length + 1).split('/')[0])
    .sort();
  const newest = stamps.at(-1);
  if (!newest) return new Map<string, string>();
  const heads = `${SNAPSHOT_REFS}/${newest}/heads/`;
  return new Map(
    readRefs(heads).map((ref) => [
      ref.slice(heads.length),
      readGit('rev-parse', ref).trim(),
    ]),
  );
};

/** Refuses unless a rebase is running and the newest snapshot holds the commit it started from. */
const requireSnapshotOfRebase = () => {
  const dir = requireRebase();
  const branch = readIfPresent(join(dir, 'head-name'))
    .trim()
    .replace(/^refs\/heads\//, '');
  const startedFrom = readIfPresent(join(dir, 'orig-head')).trim();
  const snapshot = newestSnapshotBranches();
  if (snapshot.get(branch) !== startedFrom)
    fail(
      `the newest snapshot does not hold ${branch} at ${startedFrom.slice(0, 10)}, where this rebase started, so stack-plan restore could not undo the command`,
    );
  return snapshot;
};

const isShortFlagWith = (letters: RegExp) => (arg: string) =>
  /^-[^-]/.test(arg) && letters.test(arg.slice(1));

/** Why the passthrough refuses `args`, or undefined where it runs them. */
const refusal = (args: string[], recorded: Set<string>) => {
  const [verb = '', ...rest] = args;
  if (!verb) return 'name a git command';
  if (verb.startsWith('-'))
    return 'a global option before the command could rename it';
  if (readGitQuiet('config', '--get', `alias.${verb}`))
    return `${verb} is a git alias, which could stand for a refused command`;
  if (ALWAYS_REFUSED_VERBS.has(verb)) return `git ${verb} is never run here`;
  if (verb === 'reflog' && rest.includes('expire'))
    return 'reflog expire drops the history restore falls back on';
  if (verb === 'notes' && rest.includes('prune'))
    return 'notes prune drops placements the snapshot may not hold';
  if (verb === 'rebase' && rest.includes('--abort'))
    return 'abort runs only when the user says so, through rebase.mts abort';
  if (rest.some((arg) => arg.includes(SNAPSHOT_REFS)))
    return 'the snapshot refs are what restore puts back';
  const names = rest.filter((arg) => !arg.startsWith('-'));
  const isRecorded = (name: string) =>
    recorded.has(name.replace(/^refs\/heads\//, ''));
  if (
    verb === 'branch' &&
    rest.some((arg) => arg === '--delete' || isShortFlagWith(/[dD]/)(arg)) &&
    names.some(isRecorded)
  )
    return 'deleting a branch the snapshot recorded';
  if (verb === 'update-ref' && rest.includes('--stdin'))
    return 'update-ref --stdin could delete a recorded branch';
  if (verb === 'update-ref' && rest.includes('-d') && names.some(isRecorded))
    return 'deleting a branch the snapshot recorded';
  return undefined;
};

const gitPassThrough = (args: string[]) => {
  const snapshot = requireSnapshotOfRebase();
  const reason = refusal(args, new Set(snapshot.keys()));
  if (reason) fail(`refused: ${reason}`);
  process.exit(run('git', args));
};

const COMMANDS: Record<string, (args: string[]) => void> = {
  export: passThrough('export'),
  mode: passThrough('mode'),
  preview: passThrough('preview'),
  start,
  status,
  continue: continueRebase,
  abort,
  verify: passThrough('verify'),
  compare: (args) =>
    process.exit(run('stack-plan', ['restore', '-n', ...args])),
  git: gitPassThrough,
};

const [command = '', ...args] = process.argv.slice(2);
const handler =
  COMMANDS[command] ??
  fail(`usage: rebase.mts ${Object.keys(COMMANDS).join('|')} [args]`);
try {
  process.chdir(readGit('rev-parse', '--show-toplevel').trim());
  handler(args);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
