import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildStack,
  editPlan,
  makeRepo,
  placeAbove,
  type Repo,
  type Run,
} from '../../../../../scripts/stack-plan.fixture.mts';

const REBASE_SCRIPT = fileURLToPath(new URL('./rebase.mts', import.meta.url));

const output = (run: Run) => `${run.stdout}\n${run.stderr}`;

const passThrough = (repo: Repo, ...args: string[]) =>
  repo.runScript(REBASE_SCRIPT, 'git', ...args);

const assertRefused = (run: Run, reason: RegExp) => {
  assert.notEqual(run.status, 0, output(run));
  assert.match(run.stderr, reason);
};

const tip = (repo: Repo, ref: string) => repo.git('rev-parse', ref).trim();

const rebaseInProgress = (repo: Repo) =>
  existsSync(join(repo.dir, '.git/rebase-merge'));

/** p1 adds one.txt and wip edits it, so replaying wip onto main stops on a modify/delete of one.txt. */
const stackEditingOne = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
  ]);
  repo.commit('edit one', { 'one.txt': 'one edited\n' });
  return repo;
};

const snapshot = (repo: Repo) => {
  const run = repo.stackPlan('snapshot', '-b', 'main');
  assert.equal(run.status, 0, output(run));
};

const startRebaseOntoMain = (repo: Repo) => {
  assert.throws(() => repo.git('rebase', '--onto', 'main', 'p1'));
  assert.match(repo.git('status', '--porcelain'), /^DU one\.txt$/m);
};

/** A modify/delete stop in a rebase that started right after a snapshot. */
const stoppedAfterSnapshot = (t: TestContext) => {
  const repo = stackEditingOne(t);
  snapshot(repo);
  startRebaseOntoMain(repo);
  return repo;
};

/** Applies a plan with one stop at the end of p1, carrying `message`, and returns rebase.mts status at that stop. */
const statusAtStop = (t: TestContext, message: string) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  editPlan(repo, (lines) =>
    placeAbove(
      lines,
      `stop ${message}`,
      (line) => line === 'update-ref refs/heads/p1',
    ),
  );
  const paused = repo.stackPlan('apply', '-b', 'main');
  assert.equal(paused.status, 0, output(paused));
  assert.ok(rebaseInProgress(repo));
  return repo.runScript(REBASE_SCRIPT, 'status');
};

describe('rebase.mts status - at a plan stop - says whose stop it is from its message', () => {
  test("a stop starting agent: is the agent's, to make the change and continue", (t) => {
    const run = statusAtStop(t, 'agent: unlink the threat model');

    assert.equal(run.status, 0, output(run));
    assert.match(
      run.stdout,
      /^agent stop: +b:p1: agent: unlink the threat model; yours, make the change it names, commit it, then continue$/m,
    );
    assert.doesNotMatch(run.stdout, /user stop:/);
  });

  test("a stop starting restack: is the agent's, to split HEAD", (t) => {
    const run = statusAtStop(t, 'restack: split add one');

    assert.match(
      run.stdout,
      /^restack stop: +b:p1: restack: split add one; yours/m,
    );
    assert.doesNotMatch(run.stdout, /user stop:/);
  });

  test("any other stop is the user's, and status carries its message", (t) => {
    const run = statusAtStop(t, 'run yarn install');

    assert.match(
      run.stdout,
      /^user stop: +b:p1: run yarn install; planned for the user, hand over with its message, never continue past it$/m,
    );
  });
});

describe('rebase.mts git - takes a git command - runs it at a rebase stop, or refuses it', () => {
  describe('the snapshot gate', () => {
    test('runs the command if the newest snapshot holds the commit the rebase started from', (t) => {
      const repo = stoppedAfterSnapshot(t);

      const run = passThrough(repo, 'rev-parse', 'HEAD');

      assert.equal(run.status, 0, output(run));
    });

    test('refuses if no snapshot exists, because stack-plan restore could not undo the command', (t) => {
      const repo = stackEditingOne(t);
      startRebaseOntoMain(repo);

      assertRefused(
        passThrough(repo, 'rev-parse', 'HEAD'),
        /newest snapshot does not hold wip/,
      );
    });

    test('refuses if wip moved on after the newest snapshot, because restore would lose the newer commit', (t) => {
      const repo = stackEditingOne(t);
      snapshot(repo);
      repo.commit('more wip', { 'more.txt': 'more\n' });
      startRebaseOntoMain(repo);

      assertRefused(
        passThrough(repo, 'rev-parse', 'HEAD'),
        /newest snapshot does not hold wip/,
      );
    });

    test('refuses if no rebase is in progress, even with a fresh snapshot', (t) => {
      const repo = stackEditingOne(t);
      snapshot(repo);

      assertRefused(passThrough(repo, 'rev-parse', 'HEAD'), /no rebase/);
    });
  });

  describe('the denylist', () => {
    for (const [command, reason] of [
      [['push', 'origin', 'wip'], /never run/],
      [['pull'], /never run/],
      [['gc'], /never run/],
      [['reflog', 'expire', '--all'], /reflog expire/],
      [['notes', '--ref=refs/notes/target', 'prune'], /notes prune/],
      [['rebase', '--abort'], /abort/],
      [['-c', 'alias.p=push', 'p'], /global option/],
    ] as const)
      test(`refuses git ${command.join(' ')} and leaves the rebase stopped`, (t) => {
        const repo = stoppedAfterSnapshot(t);

        assertRefused(passThrough(repo, ...command), reason);
        assert.ok(rebaseInProgress(repo));
      });

    test('refuses a configured alias, because it could stand for push', (t) => {
      const repo = stoppedAfterSnapshot(t);
      repo.git('config', 'alias.p', 'push');

      assertRefused(passThrough(repo, 'p'), /alias/);
    });

    test('refuses deleting a branch the snapshot recorded, by branch -D, a flag cluster or update-ref -d', (t) => {
      const repo = stoppedAfterSnapshot(t);
      const p1 = tip(repo, 'p1');

      assertRefused(passThrough(repo, 'branch', '-D', 'p1'), /recorded/);
      assertRefused(passThrough(repo, 'branch', '-fd', 'p1'), /recorded/);
      assertRefused(
        passThrough(repo, 'update-ref', '-d', 'refs/heads/p1'),
        /recorded/,
      );
      assert.equal(tip(repo, 'p1'), p1);
    });

    test('deletes a branch the snapshot did not record, because restore never needs it', (t) => {
      const repo = stoppedAfterSnapshot(t);
      repo.git('branch', 'scratch', 'main');

      const run = passThrough(repo, 'branch', '-D', 'scratch');

      assert.equal(run.status, 0, output(run));
      assert.throws(() => tip(repo, 'refs/heads/scratch'));
    });

    test('refuses deleting a snapshot ref, because restore reads the tips from those refs', (t) => {
      const repo = stoppedAfterSnapshot(t);
      const [ref = ''] = repo
        .git('for-each-ref', '--format=%(refname)', 'refs/stackplan-snapshot')
        .split('\n');

      assertRefused(
        passThrough(repo, 'update-ref', '-d', ref),
        /snapshot refs/,
      );
      assert.ok(tip(repo, ref));
    });
  });

  describe('a modify/delete stop', () => {
    test('git rm resolves the conflict, and rebase --continue then finishes the rebase without the file', (t) => {
      const repo = stoppedAfterSnapshot(t);

      const removal = passThrough(repo, 'rm', '-q', 'one.txt');
      assert.equal(removal.status, 0, output(removal));
      assert.equal(repo.git('diff', '--name-only', '--diff-filter=U'), '');

      const finished = passThrough(repo, 'rebase', '--continue');
      assert.equal(finished.status, 0, output(finished));
      assert.ok(!rebaseInProgress(repo));
      assert.ok(!existsSync(join(repo.dir, 'one.txt')));
    });
  });
});
