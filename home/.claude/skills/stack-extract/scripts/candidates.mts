#!/usr/bin/env node
// Saves each extract candidate up to the last ready branch, with its own change, for the stack-extract skill to read.
// Usage: candidates.mts [<last-ready-branch>] [--base <ref>]; ../SKILL.md says when to run it.

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

type Member = {
  name: string;
  marked: boolean;
  needs: string[];
  on: string | null;
  start: string | null;
  replay: string | null;
};
type ExtractableReport = {
  base: string;
  baseSha: string;
  chains: { moveConflict: string | null; members: Member[] }[];
  blocked: { name: string; reason: string }[];
  untested: string[];
};

const STACK_PLAN_SCRIPT = join(homedir(), 'scripts', 'stack-plan.mts');

const readGit = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });

const mainCheckout = dirname(
  readGit(
    process.cwd(),
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ).trim(),
);
const resultsPath = join(
  mainCheckout,
  '.agent-context',
  '.tmp',
  'stack-extract-results',
);

const fileNameOf = (branch: string) => branch.replaceAll('/', '-');

const readConfig = (...args: string[]) => {
  try {
    return readGit(mainCheckout, 'config', ...args);
  } catch {
    return '';
  }
};

// Without an argument, the cut is the top unmarked branch below the unfinished marker, in the saved stack order.
const topFinishedBranch = () => {
  const unfinished = new Set(
    readConfig('--get-regexp', '^branch\\..*\\.stackunfinished$')
      .split('\n')
      .filter((line) => line.endsWith(' true'))
      .map((line) => line.slice('branch.'.length, line.lastIndexOf('.'))),
  );
  const order = readConfig('--get', 'stackplan.order').trim().split(/\s+/);
  const firstUnfinished = order.findIndex((branch) => unfinished.has(branch));
  return order
    .slice(0, firstUnfinished === -1 ? order.length : firstUnfinished)
    .findLast((branch) => branch && !branch.startsWith('__'));
};

const args = process.argv.slice(2);
const named = args[0] && !args[0].startsWith('-') ? args.shift() : undefined;
const lastReady = named ?? topFinishedBranch();
const extractableArgs = args;
if (!lastReady) {
  console.error(
    'No unmarked branch sits below the unfinished marker: name the last ready branch.\nUsage: candidates.mts [<last-ready-branch>] [--base <ref>]',
  );
  process.exit(2);
}
if (!named)
  console.log(
    `cut:    ${lastReady}, the top branch below the unfinished marker`,
  );
readGit(mainCheckout, 'rev-parse', '--verify', `refs/heads/${lastReady}`);

// --upto keeps the branches above the cut out of the chains, so their needs cannot join branches below it.
const fullReport: ExtractableReport = JSON.parse(
  execFileSync(
    'node',
    [
      STACK_PLAN_SCRIPT,
      'extractable',
      '--json',
      '--upto',
      lastReady,
      ...extractableArgs,
    ],
    {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  ),
);
// A chain left with only __ members has no candidate in it.
const chains = fullReport.chains.filter(({ members }) =>
  members.some((member) => !member.marked),
);
const { untested: notReady, ...rest } = fullReport;
const report = { ...rest, lastReady, chains, notReady };
mkdirSync(resultsPath, { recursive: true });
writeFileSync(
  join(resultsPath, 'candidates.json'),
  JSON.stringify(report, null, 2),
);

const onOf = new Map(
  report.chains.flatMap(({ members }) =>
    members.map((member) => [member.name, member.on] as const),
  ),
);
const lineOf = (name: string): string[] => {
  const below = onOf.get(name);
  return below ? [...lineOf(below), name] : [name];
};
for (const { moveConflict, members } of report.chains) {
  const names = members.map((member) => member.name).join(' → ');
  if (moveConflict) {
    console.log(`! ${names}: not a candidate, ${moveConflict}`);
    continue;
  }
  for (const { name, marked, start, replay } of members) {
    if (marked) {
      console.log(`--- ${name}  marked already`);
      continue;
    }
    if (!start || !replay) {
      console.log(
        `! ${name}: its line of copies, ${lineOf(name).join(' → ')}, conflicts on ${report.base}`,
      );
      continue;
    }
    const diffPath = join(resultsPath, `${fileNameOf(name)}.diff`);
    writeFileSync(diffPath, readGit(mainCheckout, 'diff', start, replay));
    console.log(`=== ${name}  ${start.slice(0, 10)}..${replay.slice(0, 10)}`);
    console.log(`diff:   ${diffPath}`);
    console.log(readGit(mainCheckout, 'diff', '--stat=200', start, replay));
  }
}
for (const { name, reason } of report.blocked) {
  console.log(`✗ ${name}: cannot leave, ${reason}`);
}
if (notReady.length)
  console.log(`not ready, above ${lastReady}: ${notReady.join(', ')}`);
console.log(`saved:  ${join(resultsPath, 'candidates.json')}`);
