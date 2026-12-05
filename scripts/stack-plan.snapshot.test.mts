import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';

import {
  buildStack,
  makeRepo,
  planPath,
  type Repo,
  type Run,
} from './stack-plan.fixture.mts';

const output = (run: Run) => `${run.stdout}\n${run.stderr}`;

const succeed = (repo: Repo, ...args: string[]) => {
  const run = repo.stackPlan(...args, '-b', 'main');
  assert.equal(run.status, 0, output(run));
  return output(run);
};

const tip = (repo: Repo, ref: string) => repo.git('rev-parse', ref).trim();

/** Two branches with a file each, a placement note on wip's commit, a declared need and an exported plan. */
const stack = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  repo.git('notes', '--ref=refs/notes/target', 'add', '-m', 'p1', 'wip');
  repo.git('config', '--add', 'branch.p2.stackNeeds', 'p1');
  succeed(repo, 'export');
  return repo;
};

const state = (repo: Repo) => ({
  wip: tip(repo, 'wip'),
  p1: tip(repo, 'p1'),
  p2: tip(repo, 'p2'),
  notes: tip(repo, 'refs/notes/target'),
  needs: repo.git('config', '--get-all', 'branch.p2.stackNeeds').trim(),
  plan: readFileSync(planPath(repo), 'utf8'),
});

test('restore puts back every branch, the notes, the config and the plan the snapshot recorded', (t) => {
  const repo = stack(t);
  succeed(repo, 'snapshot');
  const before = state(repo);

  repo.git('branch', '-f', 'p2', 'p1');
  repo.commit('more wip', { 'more.txt': 'more\n' });
  repo.git('notes', '--ref=refs/notes/target', 'add', '-f', '-m', 'p2', 'wip');
  repo.git('config', '--unset-all', 'branch.p2.stackNeeds');
  writeFileSync(planPath(repo), 'edited\n');
  succeed(repo, 'restore');

  assert.deepEqual(state(repo), before);
});

test('restore recreates a branch deleted since the snapshot at its recorded tip', (t) => {
  const repo = stack(t);
  succeed(repo, 'snapshot');
  const p1 = tip(repo, 'p1');

  repo.git('branch', '-D', 'p1');
  succeed(repo, 'restore');

  assert.equal(tip(repo, 'p1'), p1);
});

test('restore leaves a branch made since the snapshot in place and prints the command that deletes it (it may hold work)', (t) => {
  const repo = stack(t);
  succeed(repo, 'snapshot');

  repo.git('branch', 'p3', 'p2');
  const restored = succeed(repo, 'restore');

  assert.equal(tip(repo, 'p3'), tip(repo, 'p2'));
  assert.match(restored, /git branch -D p3$/m);
});

test('restore from another branch refuses and moves no branch, because resetting would leave HEAD behind', (t) => {
  const repo = stack(t);
  succeed(repo, 'snapshot');
  repo.git('branch', '-f', 'p2', 'p1');
  repo.git('checkout', '-q', 'main');

  const run = repo.stackPlan('restore', '-b', 'main');

  assert.notEqual(run.status, 0);
  assert.match(output(run), /Check out wip first/);
  assert.equal(tip(repo, 'p2'), tip(repo, 'p1'));
});

test('restore refuses uncommitted changes the reset would overwrite, and moves no branch', (t) => {
  const repo = stack(t);
  succeed(repo, 'snapshot');
  repo.git('branch', '-f', 'p2', 'p1');
  repo.commit('change notes', { 'notes.txt': 'changed\n' });
  writeFileSync(`${repo.dir}/notes.txt`, 'uncommitted\n');

  const run = repo.stackPlan('restore', '-b', 'main');

  assert.notEqual(run.status, 0);
  assert.equal(tip(repo, 'p2'), tip(repo, 'p1'));
  assert.equal(readFileSync(`${repo.dir}/notes.txt`, 'utf8'), 'uncommitted\n');
});

test('restore refuses while a rebase is in progress (aborting it is the user’s call)', (t) => {
  const repo = stack(t);
  succeed(repo, 'snapshot');
  repo.setEnv('GIT_SEQUENCE_EDITOR', 'sed -i 1s/^pick/edit/');
  repo.git('rebase', '-i', 'main');

  const run = repo.stackPlan('restore', '-b', 'main');

  assert.notEqual(run.status, 0);
  assert.match(output(run), /A rebase is in progress/);
});

test('restore -n reports a moved branch and a matching tree after a reword that keeps the code, and changes nothing', (t) => {
  const repo = stack(t);
  succeed(repo, 'snapshot');
  const p2 = tip(repo, 'p2');

  repo.git('commit', '-q', '--amend', '-m', 'wip notes, reworded');
  repo.git('branch', '-f', 'p2', 'p1');
  const compared = succeed(repo, 'restore', '-n');

  assert.match(compared, new RegExp(`p2  ${p2.slice(0, 10)} → `));
  assert.match(compared, /the tree of wip matches the snapshot/);
  assert.equal(tip(repo, 'p2'), tip(repo, 'p1'));
});

test('restore -n lists a file whose code changed since the snapshot', (t) => {
  const repo = stack(t);
  succeed(repo, 'snapshot');

  repo.commit('change one', { 'one.txt': 'changed\n' });
  const compared = succeed(repo, 'restore', '-n');

  assert.match(compared, /the tree of wip differs/);
  assert.match(compared, /one\.txt/);
});

test('apply takes a snapshot before it rebases, so restore undoes the rebase', (t) => {
  const repo = stack(t);
  const before = tip(repo, 'p1');
  const lines = readFileSync(planPath(repo), 'utf8').split('\n');
  const wipPick = lines.find((line) => line.includes('wip notes'))!;
  writeFileSync(
    planPath(repo),
    lines
      .filter((line) => line !== wipPick)
      .flatMap((line) =>
        line === 'update-ref refs/heads/p1' ? [wipPick, line] : [line],
      )
      .join('\n'),
  );

  const applied = succeed(repo, 'apply');
  assert.notEqual(tip(repo, 'p1'), before);
  assert.match(applied, /snapshot \d{6}-\d{6}/);
  succeed(repo, 'restore');

  assert.equal(tip(repo, 'p1'), before);
});

test('snapshot keeps only the latest ten, dropping older ones as new ones are taken', (t) => {
  const repo = stack(t);
  for (let i = 0; i < 12; i++) succeed(repo, 'snapshot');

  const listed = succeed(repo, 'snapshot', '--list');

  assert.equal(listed.match(/^\d{6}-\d{6}/gm)?.length, 10);
});
