#!/usr/bin/env node
// Runs npm scripts at the base and at each candidate's replay commit, and sorts each failure.
// Usage: checks.mts <script>... [--changed <script>...], a script in a subdirectory's package.json named <dir>#<script>; run candidates.mts and worktree.mts open first, per ../SKILL.md.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

type Member = {
  name: string;
  marked: boolean;
  on: string | null;
  start: string | null;
  replay: string | null;
};
type ExtractableReport = {
  baseSha: string;
  chains: { moveConflict: string | null; members: Member[] }[];
};
type CheckedRef = { name: string; ref: string; start?: string; below?: string };

const CHANGED_PATHS_FLAG = '--changed';
// npm script names use ':' and '/', but not '#'.
const DIR_SEPARATOR = '#';

/** Splits `<dir>#<script>` into the package directory and the script, the directory empty for the root. */
const parseScript = (spec: string) => {
  const at = spec.indexOf(DIR_SEPARATOR);
  return at < 0
    ? { dir: '', script: spec }
    : { dir: spec.slice(0, at), script: spec.slice(at + 1) };
};

const WORKTREE_SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  'worktree.mts',
);
const BASELINE_NAME = 'baseline';

const fail = (message: string): never => {
  console.error(`✗ ${message}`);
  process.exit(1);
};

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
const worktreePath = join(
  mainCheckout,
  '.agent-context',
  '.tmp',
  'stack-extract',
);
const resultsPath = join(
  mainCheckout,
  '.agent-context',
  '.tmp',
  'stack-extract-results',
);
const checksPath = join(resultsPath, 'checks');

const fileNameOf = (branch: string) => branch.replaceAll('/', '-');

const run = (command: string, args: string[]) => {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
};

// npm hands the script to sh -c as one argument, which Linux caps at 128 KiB.
const BATCH_BYTES = 100_000;

const batchesOf = (paths: string[]) => {
  const batches: string[][] = [[]];
  let bytes = 0;
  for (const path of paths) {
    if (bytes + path.length + 1 > BATCH_BYTES && batches.at(-1)!.length) {
      batches.push([]);
      bytes = 0;
    }
    batches.at(-1)!.push(path);
    bytes += path.length + 1;
  }
  return batches;
};

const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

// npm's own failure lines and tsc's totals repeat in every failing run, so they say nothing.
const isErrorLine = (line: string) =>
  /\berror\b/i.test(line) &&
  !/^npm (error|ERR!)/.test(line) &&
  !/^Found \d+ errors?\b/.test(line);

/** Returns the error lines, each indented one prefixed with the file heading above it, as ESLint prints them. */
const errorLinesOf = (output: string) => {
  let heading = '';
  const errorLines: string[] = [];
  for (const line of stripAnsi(output).split('\n')) {
    if (/^\S/.test(line)) {
      heading = line;
    }
    if (isErrorLine(line)) {
      errorLines.push(/^\s/.test(line) ? `${heading} ${line.trim()}` : line);
    }
  }
  return errorLines;
};

// Line and column shift between commits, so the comparison leaves them out.
const withoutPosition = (line: string) =>
  line
    .replace(/\(\d+,\d+\)|:\d+:\d+/g, '')
    .replace(/\s\d+:\d+\s/g, ' ')
    .trim();

const MISSING_MODULE =
  /^(?<file>[^\s(:]+)(?:\(\d+,\d+\)|:\d+:\d+).*Cannot find module '(?<spec>[^']+)'/;

const packageNameOf = (spec: string) =>
  spec
    .split('/')
    .slice(0, spec.startsWith('@') ? 2 : 1)
    .join('/');

const isIgnoredByGit = (path: string) =>
  spawnSync('git', ['check-ignore', '--quiet', path], { cwd: mainCheckout })
    .status === 0;

const hasLinkedPackage = (fromFile: string, packageName: string) => {
  for (let dir = dirname(fromFile); ; dir = dirname(dir)) {
    if (existsSync(join(worktreePath, dir, 'node_modules', packageName))) {
      return true;
    }
    if (dir === '.' || dir === dirname(dir)) {
      return false;
    }
  }
};

/** Returns the setup gap behind a missing-module error line, if it has one; `dir` is the package the script ran in. */
const setupGapOf = (line: string, dir: string) => {
  const match = MISSING_MODULE.exec(line)?.groups;
  if (!match) {
    return undefined;
  }
  const { file, spec } = match;
  if (spec.startsWith('.')) {
    const path = normalize(join(dir, dirname(file), spec));
    return isIgnoredByGit(path)
      ? { file, gap: `${path} is ignored by git, so the worktree lacks it` }
      : undefined;
  }
  const packageName = packageNameOf(spec);
  return hasLinkedPackage(join(dir, file), packageName)
    ? undefined
    : { file, gap: `${packageName} is missing from the linked node_modules` };
};

const fileOf = (line: string) =>
  /^(?<file>[^\s(:]+)(?:\(\d+,\d+\)|:\d+:\d+)/.exec(line)?.groups?.file;

/** Sorts one check's result as a pass, inherited from below, a setup gap or a failure of its own. */
const verdictOf = (
  status: number | null,
  output: string,
  inheritedErrors: Set<string>,
  dir: string,
) => {
  if (/Missing script:/.test(output)) {
    return { verdict: 'absent', detail: 'the script does not exist here' };
  }
  if (status === 0) {
    return { verdict: 'pass', detail: '' };
  }
  const errors = errorLinesOf(output);
  const newErrors = errors.filter(
    (line) => !inheritedErrors.has(withoutPosition(line)),
  );
  if (!errors.length) {
    return { verdict: 'fails', detail: `exit ${status}, no error line found` };
  }
  if (!newErrors.length) {
    return { verdict: 'inherited', detail: withoutPosition(errors[0]) };
  }
  const gaps = newErrors.flatMap((line) => setupGapOf(line, dir) ?? []);
  const gapFiles = new Set(gaps.map(({ file }) => file));
  const unexplained = newErrors.filter((line) => {
    const file = fileOf(line);
    return !file || !gapFiles.has(file);
  });
  if (!unexplained.length) {
    return {
      verdict: 'setup gap',
      detail: gaps.map(({ gap }) => gap).join('; '),
    };
  }
  return { verdict: 'fails', detail: unexplained[0].trim() };
};

const scriptArgs = process.argv.slice(2);
const changedFlagAt = scriptArgs.indexOf(CHANGED_PATHS_FLAG);
const wholeTreeScripts =
  changedFlagAt < 0 ? scriptArgs : scriptArgs.slice(0, changedFlagAt);
const changedPathScripts =
  changedFlagAt < 0 ? [] : scriptArgs.slice(changedFlagAt + 1);
if (!wholeTreeScripts.length && !changedPathScripts.length) {
  fail(`usage: checks.mts <script>... [${CHANGED_PATHS_FLAG} <script>...]`);
}
const candidatesPath = join(resultsPath, 'candidates.json');
if (!existsSync(candidatesPath)) {
  fail(`no ${candidatesPath}; run candidates.mts first`);
}
const report: ExtractableReport = JSON.parse(
  readFileSync(candidatesPath, 'utf8'),
);

const labelOf = ({ name, marked }: Member) =>
  marked ? `${name} (marked)` : name;

const checkedRefs: CheckedRef[] = [
  { name: BASELINE_NAME, ref: report.baseSha },
  ...report.chains
    .filter((chain) => !chain.moveConflict)
    .flatMap(({ members }) =>
      // A __ member is checked so its errors count as inherited, and labelled so it is not read as a candidate.
      members.flatMap((member) => {
        const { on, start, replay } = member;
        const below = members.find(({ name }) => name === on);
        return replay && start
          ? [
              {
                name: labelOf(member),
                ref: replay,
                start,
                below: below ? labelOf(below) : BASELINE_NAME,
              },
            ]
          : [];
      }),
    ),
];

mkdirSync(checksPath, { recursive: true });
const errorsAt = new Map<string, Set<string>>();
const refsByLockfileWarning = new Map<string, string[]>();
const summary: string[] = [];
const record = (line: string) => {
  console.log(line);
  summary.push(line);
  writeFileSync(join(checksPath, 'summary.txt'), `${summary.join('\n')}\n`);
};

const scriptBodyAtBase = (dir: string, script: string) => {
  try {
    const packageJson = JSON.parse(
      readGit(
        mainCheckout,
        'show',
        `${report.baseSha}:${join(dir, 'package.json')}`,
      ),
    );
    const body: unknown = packageJson.scripts?.[script];
    return typeof body === 'string' ? body : undefined;
  } catch {
    return undefined;
  }
};
// A chain stops at its first failing step, so a verdict on it says nothing about the steps after.
for (const spec of [...wholeTreeScripts, ...changedPathScripts]) {
  const { dir, script } = parseScript(spec);
  const body = scriptBodyAtBase(dir, script);
  if (!body?.includes('&&')) {
    continue;
  }
  const steps = body
    .split('&&')
    .map((step) => step.trim().replace(/^(yarn|npm)( run)? /, ''))
    .map((step) => (dir ? `${dir}${DIR_SEPARATOR}${step}` : step));
  record(
    `! ${spec} chains steps with &&, so a failing step hides the rest; name them instead: ${steps.join(' ')}`,
  );
}

for (const { name, ref, start, below } of checkedRefs) {
  const moved = run('node', [WORKTREE_SCRIPT, 'goto', ref]);
  writeFileSync(join(checksPath, `${fileNameOf(name)}.goto.txt`), moved.output);
  if (moved.status !== 0) {
    record(`${name}  goto failed, see ${fileNameOf(name)}.goto.txt`);
    continue;
  }
  for (const warning of moved.output.split('\n')) {
    if (warning.startsWith('! ')) {
      refsByLockfileWarning.set(warning, [
        ...(refsByLockfileWarning.get(warning) ?? []),
        name,
      ]);
    }
  }
  const errorsHere = new Set<string>();
  const changedPaths = start
    ? readGit(
        mainCheckout,
        'diff',
        '--name-only',
        '--diff-filter=d',
        start,
        ref,
      )
        .split('\n')
        .filter(Boolean)
    : [];
  for (const spec of [...wholeTreeScripts, ...changedPathScripts]) {
    const { dir, script } = parseScript(spec);
    const takesPaths = changedPathScripts.includes(spec);
    const pathsHere = dir
      ? changedPaths
          .filter((path) => path.startsWith(`${dir}/`))
          .map((path) => path.slice(dir.length + 1))
      : changedPaths;
    if (takesPaths && !pathsHere.length) {
      record(`${name}  ${spec}  skipped  no changed file to check`);
      continue;
    }
    const batches = takesPaths ? batchesOf(pathsHere) : [[]];
    const results = batches.map((paths) =>
      run('npm', [
        '--prefix',
        join(worktreePath, dir),
        'run',
        script,
        ...(paths.length ? ['--', ...paths] : []),
      ]),
    );
    const result = {
      status: results.find(({ status }) => status !== 0)?.status ?? 0,
      output: results.map(({ output }) => output).join('\n'),
    };
    const outputName = `${fileNameOf(name)}.${spec.replaceAll(/[:#/]/g, '-')}.txt`;
    writeFileSync(join(checksPath, outputName), result.output);
    for (const line of errorLinesOf(result.output)) {
      errorsHere.add(withoutPosition(line));
    }
    const inheritedErrors = new Set([
      ...(errorsAt.get(BASELINE_NAME) ?? []),
      ...(below ? (errorsAt.get(below) ?? []) : []),
    ]);
    const { verdict, detail } = verdictOf(
      result.status,
      result.output,
      inheritedErrors,
      dir,
    );
    record(`${name}  ${spec}  ${verdict}${detail ? `  ${detail}` : ''}`);
  }
  errorsAt.set(name, errorsHere);
}
for (const [warning, names] of refsByLockfileWarning) {
  const where =
    names.length === checkedRefs.length
      ? 'at every commit checked'
      : `at ${names.join(', ')}`;
  record(`${warning}, ${where}`);
}
console.log(`outputs: ${checksPath}`);
