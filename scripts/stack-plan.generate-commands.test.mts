import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  buildStack,
  makeRepo,
  type PullRequestRow,
  type Repo,
  type Run,
} from './stack-plan.fixture.mts';

const output = (run: Run) => `${run.stdout}\n${run.stderr}`;
const tip = (repo: Repo, ref: string) => repo.git('rev-parse', ref).trim();

const run = (repo: Repo, command: string, ...flags: string[]) => {
  const result = repo.stackPlan(command, '-b', 'main', ...flags);
  assert.equal(result.status, 0, output(result));
  return result;
};

const openPull = (
  repo: Repo,
  number: number,
  head: string,
  base: string,
): PullRequestRow => ({
  number,
  headRefName: head,
  headRefOid: tip(repo, head),
  baseRefName: base,
  mergedAt: '',
  mergeCommit: null,
  mergeable: 'MERGEABLE',
});

const branchCommands = (repo: Repo) =>
  readFileSync(
    join(repo.dir, '.agent-context/active-work-context/branchcommands.md'),
    'utf8',
  );

test('generate-commands lists the main stack, then the extracted copies, each with its own PR marker, and leaves branches with a PR out of Create PR', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: '__b', subject: 'add b', files: { 'b.txt': 'b\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
  repo.setPullRequests('open', [
    openPull(repo, 1, 'p1', 'main'),
    openPull(repo, 3, 'a', 'main'),
  ]);

  run(repo, 'gc');

  const commands = branchCommands(repo);
  assert.equal(
    commands.slice(commands.indexOf('## Stack')),
    [
      '## Stack',
      '',
      '```text',
      'main',
      'p1 #1',
      '--- PRs stop here ---',
      '__a → a on main #3',
      '__b → b on main',
      'p2',
      '```',
      '',
      '## PR review',
      '',
      '/pr-review p1 main',
      '',
      '--- PRs stop here ---',
      '',
      '/pr-review p2 __b',
      '',
      '### Extracted copies',
      '',
      '/pr-review a main',
      '',
      '--- PRs stop here ---',
      '',
      '/pr-review b main',
      '',
      '## PR summary',
      '',
      '/pr-summary p1 main body-only',
      '',
      '--- PRs stop here ---',
      '',
      '/pr-summary p2 __b body-only',
      '',
      '### Extracted copies',
      '',
      '/pr-summary a main body-only',
      '',
      '--- PRs stop here ---',
      '',
      '/pr-summary b main body-only',
      '',
      '## Create PR',
      '',
      '_Waits: `p2` sits on `__b`, which stays local; its PR waits until the extracted chains merge._',
      '',
      '### Extracted copies',
      '',
      'pr-create b main',
      '',
    ].join('\n'),
  );
});

test('generate-commands targets a copy stacked on a lower copy at that copy, and shows a source not extracted yet only in the stack', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: '__b', subject: 'more a', files: { 'a.txt': 'a\nmore\n' } },
  ]);
  run(repo, 'extract', '--apply');
  repo.commit('add c', { 'c.txt': 'c\n' });
  repo.git('branch', '__c');

  run(repo, 'gc');

  const commands = branchCommands(repo);
  assert.match(commands, /^__b → b on a$/m);
  assert.match(
    commands,
    /^__c → c not extracted yet: stack-plan extract --apply$/m,
  );
  assert.match(commands, /^pr-create b a$/m);
  assert.doesNotMatch(commands, /pr-create c /);
});

test('export writes the same branchcommands.md as generate-commands, and asks gh for the open PRs only once for both', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  repo.addOrigin();
  repo.setPullRequests('open', [openPull(repo, 1, 'p1', 'main')]);
  run(repo, 'gc');
  const generated = branchCommands(repo);
  rmSync(
    join(repo.dir, '.agent-context/active-work-context/branchcommands.md'),
  );
  const listedBefore = repo.pullRequestListings().length;

  run(repo, 'export');

  assert.equal(branchCommands(repo), generated);
  assert.deepEqual(repo.pullRequestListings().slice(listedBefore), ['open']);
});
