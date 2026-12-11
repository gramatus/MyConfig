import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  addToLayer,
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

test('push-commands lists the push for a branch with a new commit, and leaves out the PR below it whose push would only rerun CI', (t) => {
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
  addToLayer(repo, 'p2', [], 'more two', { 'two.txt': 'two\nmore\n' });

  const listed = run(repo, 'pc');

  assert.match(
    listed.stdout,
    /^# p2 · 1 new commit to push · rebased since the last push\ngit push --force-with-lease origin p2$/m,
  );
  assert.doesNotMatch(listed.stdout, /p1/);
});

test('push-commands prints a command several copies need once, under the name of each', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: '__b', subject: 'add b', files: { 'b.txt': 'b\n' } },
  ]);

  const listed = run(repo, 'pc');

  assert.match(
    listed.stdout,
    /^# a · not extracted\n# b · not extracted\nstack-plan extract$/m,
  );
});

test('push-commands says origin matches when no branch needs a command', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
  ]);
  repo.addOrigin();
  repo.git('push', '-q', '-u', 'origin', 'main', 'p1');

  const listed = run(repo, 'pc');

  assert.match(listed.stdout, /matches origin/);
});
