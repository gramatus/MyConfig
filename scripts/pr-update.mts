#!/usr/bin/env node
// Rewrites an open PR's title and body, and its first comment by you, from the /pr-summary files that pr-create reads.
// Usage: pr-update <branch> [--body | --comment]

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const USAGE = 'Usage: pr-update <branch> [--body | --comment]';

const args = process.argv.slice(2);
const flags = args.filter((arg) => arg.startsWith('--'));
const [branch, ...extra] = args.filter((arg) => !arg.startsWith('--'));
const unknown = flags.filter(
  (flag) => flag !== '--body' && flag !== '--comment',
);
if (!branch || extra.length > 0 || unknown.length > 0 || flags.length > 1) {
  console.error(USAGE);
  process.exit(2);
}
const wantBody = flags.length === 0 || flags[0] === '--body';
const wantComment = flags.length === 0 || flags[0] === '--comment';

const fail = (message: string): never => {
  console.error(`\n✗ ABORTED: ${message}\n`);
  process.exit(1);
};

const run = (command: string, commandArgs: string[], input?: string) => {
  console.error(`$ ${command} ${commandArgs.join(' ')}`);
  try {
    return execFileSync(command, commandArgs, {
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    return fail(
      `${command} ${commandArgs.join(' ')} failed${stderr ? `: ${stderr}` : ''}`,
    );
  }
};

const repoRoot = run('git', ['rev-parse', '--show-toplevel']);
const repoSlug = run('gh', [
  'repo',
  'view',
  '--json',
  'nameWithOwner',
  '--jq',
  '.nameWithOwner',
]);

const numbers = run('gh', [
  'pr',
  'list',
  '--head',
  branch,
  '--state',
  'open',
  '--json',
  'number',
  '--jq',
  '.[].number',
]);
const prNumber = numbers
  ? Number(numbers.split('\n')[0])
  : fail(`${branch} has no open PR; pr-create opens one.`);

const summaryDir = join(repoRoot, '.agent-context', 'localhistory');
const branchSlug = branch.replaceAll('/', '-');
const firstExisting = (...names: string[]) =>
  names.map((name) => join(summaryDir, name)).find((path) => existsSync(path));
// The old kind-first names come last, so a file /pr-summary wrote since the rename wins.
const bodyPath = firstExisting(
  `${branchSlug}.pr-body-no.md`,
  `${branchSlug}.pr-body.md`,
  `PR-BODY-NO-${branchSlug}.md`,
  `PR-BODY-${branchSlug}.md`,
);
const commentPath = firstExisting(
  `${branchSlug}.pr-comment-no.md`,
  `${branchSlug}.pr-comment.md`,
  `PR-COMMENT-NO-${branchSlug}.md`,
  `PR-COMMENT-${branchSlug}.md`,
);

if (wantBody && !bodyPath && flags.length > 0)
  fail(`no ${branchSlug}.pr-body.md in ${summaryDir}; run /pr-summary first.`);
if (wantComment && !commentPath && flags.length > 0)
  fail(
    `no ${branchSlug}.pr-comment.md in ${summaryDir}; run /pr-summary first.`,
  );
if (!bodyPath && !commentPath)
  fail(
    `neither ${branchSlug}.pr-body.md nor ${branchSlug}.pr-comment.md is in ${summaryDir}; run /pr-summary first.`,
  );

if (wantBody && bodyPath) {
  const [titleLine, ...bodyLines] = readFileSync(bodyPath, 'utf8')
    .trimStart()
    .split('\n');
  if (!titleLine.startsWith('# '))
    fail(`${bodyPath} does not start with a "# " title line.`);
  const title = titleLine.slice(2).trim();
  const body = bodyLines.join('\n').trim();

  const current: { title: string; body: string } = JSON.parse(
    run('gh', ['pr', 'view', String(prNumber), '--json', 'title,body']),
  );
  if (current.title === title && current.body.trim() === body) {
    console.log(`✓ #${prNumber}'s title and body already match ${bodyPath}`);
  } else {
    run(
      'gh',
      ['pr', 'edit', String(prNumber), '--title', title, '--body-file', '-'],
      body,
    );
    console.log(`✓ Updated #${prNumber}'s title and body from ${bodyPath}`);
  }
}

if (wantComment && commentPath) {
  const comment = readFileSync(commentPath, 'utf8').trim();
  const login = run('gh', ['api', 'user', '--jq', '.login']);
  const mine: { id: number; body: string }[] = run('gh', [
    'api',
    '--paginate',
    `repos/${repoSlug}/issues/${prNumber}/comments`,
    '--jq',
    `.[] | select(.user.login == "${login}") | {id, body}`,
  ])
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  const first = mine[0];
  if (!first) {
    run('gh', ['pr', 'comment', String(prNumber), '--body-file', commentPath]);
    console.log(
      `✓ #${prNumber} had no comment by ${login}; posted ${commentPath}`,
    );
  } else if (first.body.trim() === comment) {
    console.log(
      `✓ ${login}'s first comment on #${prNumber} already matches ${commentPath}`,
    );
  } else {
    run(
      'gh',
      [
        'api',
        '--method',
        'PATCH',
        `repos/${repoSlug}/issues/comments/${first.id}`,
        '--input',
        '-',
      ],
      JSON.stringify({ body: comment }),
    );
    console.log(
      `✓ Updated ${login}'s first comment on #${prNumber} from ${commentPath}`,
    );
  }
}
