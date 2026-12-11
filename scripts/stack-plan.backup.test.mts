import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  buildStack,
  makeRepo,
  planPath,
  type Repo,
  type Run,
} from './stack-plan.fixture.mts';

const output = (run: Run) => `${run.stdout}\n${run.stderr}`;
const tip = (repo: Pick<Repo, 'git'>, ref: string) =>
  repo.git('rev-parse', ref).trim();

const succeeds = (run: Run) => {
  assert.equal(run.status, 0, output(run));
  return run;
};

/** A stack with a bottom __ branch and two branches no PR names, a note, a stop and a plan, with only main and wip pushed. */
const stackWithLocalState = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  repo.git('notes', '--ref=refs/notes/target', 'add', '-m', 'p1', 'p1');
  repo.git('config', 'branch.p1.stackStop', 'check the migration');
  succeeds(repo.stackPlan('export', '-b', 'main'));
  repo.addOrigin();
  repo.git('push', '-q', '-u', 'origin', 'main', 'wip');
  return repo;
};

const backupRefsOnOrigin = (repo: Repo) =>
  repo
    .git('ls-remote', 'origin', 'refs/stackplan-backup/*')
    .trim()
    .split('\n')
    .map((line) => line.split('\t')[1]);

test('restore --origin on a fresh clone brings back every branch by name, the notes, the stack config and the plan, which recover cannot', (t) => {
  const repo = stackWithLocalState(t);
  succeeds(repo.stackPlan('backup', '-b', 'main'));
  const clone = repo.cloneOrigin();
  clone.git('checkout', '-q', 'wip');

  succeeds(clone.stackPlan('restore', '--origin', '-b', 'main'));

  for (const branch of ['__a', 'p1', 'p2'])
    assert.equal(tip(clone, branch), tip(repo, branch), branch);
  assert.equal(
    clone.git('notes', '--ref=refs/notes/target', 'show', 'p1').trim(),
    'p1',
  );
  assert.equal(
    clone.git('config', 'branch.p1.stackStop').trim(),
    'check the migration',
  );
  assert.equal(
    readFileSync(
      join(clone.dir, '.agent-context/active-work-context/stackplan.txt'),
      'utf8',
    ),
    readFileSync(planPath(repo), 'utf8'),
  );
});

test('restore --origin refuses on a clone whose wip holds commits the backup lacks, because restoring would reset wip to an older commit', (t) => {
  const repo = stackWithLocalState(t);
  succeeds(repo.stackPlan('backup', '-b', 'main'));
  repo.commit('later work', { 'later.txt': 'later\n' });
  repo.git('push', '-q', 'origin', 'wip');
  const clone = repo.cloneOrigin();
  clone.git('checkout', '-q', 'wip');

  const refused = clone.stackPlan('restore', '--origin', '-b', 'main');

  assert.equal(refused.status, 1, output(refused));
  assert.match(refused.stderr, /restore --origin -f/);
  assert.equal(tip(clone, 'wip'), tip(repo, 'wip'));
  assert.throws(() => clone.git('rev-parse', '--verify', '-q', 'p1'));
});

test('restore --origin -f restores the stack below a wip that moved on, and names the reset that takes wip back to where it was', (t) => {
  const repo = stackWithLocalState(t);
  succeeds(repo.stackPlan('backup', '-b', 'main'));
  const backedUp = tip(repo, 'wip');
  repo.commit('later work', { 'later.txt': 'later\n' });
  repo.git('push', '-q', 'origin', 'wip');
  const clone = repo.cloneOrigin();
  clone.git('checkout', '-q', 'wip');

  const restored = succeeds(
    clone.stackPlan('restore', '--origin', '-f', '-b', 'main'),
  );

  assert.equal(tip(clone, 'wip'), backedUp);
  assert.equal(tip(clone, 'p2'), tip(repo, 'p2'));
  assert.match(
    restored.stdout,
    new RegExp(`git reset --keep ${tip(repo, 'wip')}`),
  );
});

test('a second backup replaces the first on origin and leaves no ref behind for a branch deleted since', (t) => {
  const repo = stackWithLocalState(t);
  succeeds(repo.stackPlan('backup', '-b', 'main'));
  repo.git('branch', '-D', 'p2');

  succeeds(repo.stackPlan('backup', '-b', 'main'));

  const refs = backupRefsOnOrigin(repo);
  assert.ok(refs.includes('refs/stackplan-backup/wip/heads/p1'), `${refs}`);
  assert.ok(!refs.includes('refs/stackplan-backup/wip/heads/p2'), `${refs}`);
});

test('recover names restore --origin when origin holds a backup of the checked-out wip', (t) => {
  const repo = stackWithLocalState(t);
  succeeds(repo.stackPlan('backup', '-b', 'main'));
  const clone = repo.cloneOrigin();
  clone.git('checkout', '-q', 'wip');

  const checked = clone.stackPlan('recover', '-b', 'main');

  assert.match(output(checked), /stack-plan restore --origin/);
});
