import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  buildStack,
  landOnMain,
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

const upstreamOf = (repo: Repo, branch: string) =>
  repo
    .git('for-each-ref', '--format=%(upstream:short)', `refs/heads/${branch}`)
    .trim();

const localBranches = (repo: Repo) =>
  repo.git('for-each-ref', '--format=%(refname:short)', 'refs/heads/').trim();

/** `p1` and `p2` are pushed with PRs, then the stack is rebased onto a newer main and left unpushed, and the branches are deleted, as on a fresh clone of wip. */
const rebasedStackLost = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  repo.addOrigin();
  repo.git('push', '-q', '-u', 'origin', 'main', 'p1', 'p2');
  repo.setPullRequests('open', [
    openPull(repo, 1, 'p1', 'main'),
    openPull(repo, 2, 'p2', 'p1'),
  ]);
  landOnMain(repo, 'unrelated', { 'other.txt': 'other\n' });
  repo.git('rebase', '-q', 'main');
  repo.git('branch', '-D', 'p1', 'p2');
  return repo;
};

test('recover places each PR branch on the commit in wip that holds its change, not on its tip on origin, because wip is newer than the pushed branches', (t) => {
  const repo = rebasedStackLost(t);

  run(repo, 'recover', '--apply');

  assert.equal(tip(repo, 'p1'), tip(repo, 'wip~2'));
  assert.equal(tip(repo, 'p2'), tip(repo, 'wip~1'));
  assert.equal(upstreamOf(repo, 'p1'), 'origin/p1');
  assert.equal(repo.git('config', 'stackplan.order').trim(), 'p1 p2');
});

test('recover without --apply only reports the branches it would create', (t) => {
  const repo = rebasedStackLost(t);

  const checked = run(repo, 'recover');

  assert.match(checked.stdout, /To do it: stack-plan recover --apply/);
  assert.equal(localBranches(repo), 'main\nwip');
});

test('recover makes a PR whose commits sit higher in wip than its base an extracted copy, with its __ branch in the stack and the copy at its tip on origin', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
  repo.git('push', '-q', '-u', 'origin', 'main', 'p1', 'a');
  repo.setPullRequests('open', [
    openPull(repo, 1, 'p1', 'main'),
    openPull(repo, 2, 'a', 'main'),
  ]);
  const copyTip = tip(repo, 'a');
  repo.git('branch', '-D', 'p1', '__a', 'a');

  run(repo, 'recover', '--apply');

  assert.equal(tip(repo, 'p1'), tip(repo, 'wip~2'));
  assert.equal(tip(repo, '__a'), tip(repo, 'wip~1'));
  assert.equal(upstreamOf(repo, '__a'), '');
  assert.equal(tip(repo, 'a'), copyTip);
  assert.equal(upstreamOf(repo, 'a'), 'origin/a');
});
