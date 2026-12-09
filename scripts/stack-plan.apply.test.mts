import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  addToLayer,
  buildStack,
  editPlan,
  makeRepo,
  pickAbove,
  placeAbove,
  type Repo,
  type Run,
} from './stack-plan.fixture.mts';

const output = (run: Run) => `${run.stdout}\n${run.stderr}`;
const tip = (repo: Repo, ref: string) => repo.git('rev-parse', ref).trim();
const subjects = (repo: Repo, range: string) =>
  repo.git('log', '--format=%s', range).trim();
const noteOn = (repo: Repo, sha: string) => {
  try {
    return repo.git('notes', '--ref=refs/notes/target', 'show', sha).trim();
  } catch {
    return '';
  }
};

/** `p1` and `p2` add a file each, and one commit waits on wip, above `wip notes`. */
const waitingCommit = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  const waiting = repo.commit('more one', { 'one.txt': 'one\nmore\n' });
  return { repo, waiting };
};

const applied = (repo: Repo, ...flags: string[]) => {
  const run = repo.stackPlan('apply', '-b', 'main', ...flags);
  assert.equal(run.status, 0, output(run));
  return run;
};

test('apply moves a waiting commit placed above a branch to the end of that branch, and verify passes', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));

  const run = applied(repo);

  assert.equal(subjects(repo, 'main..p1'), 'more one\nadd one');
  assert.equal(subjects(repo, 'p1..p2'), 'add two');
  assert.equal(subjects(repo, 'p2..wip'), 'wip notes');
  assert.match(output(run), /tree matches the pre-rebase tip/);
});

test('preview saves the placement as a note, previews the replay and rewrites nothing', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));
  const wipTip = tip(repo, 'wip');

  const run = repo.stackPlan('preview', '-b', 'main');

  assert.equal(run.status, 0, output(run));
  assert.match(output(run), /all \d+ picks apply cleanly in memory/);
  assert.equal(noteOn(repo, waiting), 'p1');
  assert.equal(tip(repo, 'wip'), wipTip);
});

test('preview -n previews the placements in the file without writing a note', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));

  const run = repo.stackPlan('preview', '-n', '-b', 'main');

  assert.equal(run.status, 0, output(run));
  assert.match(output(run), /all \d+ picks apply cleanly in memory/);
  assert.equal(noteOn(repo, waiting), '');
});

test('apply refuses a plan whose replay would conflict, names -f, and rewrites nothing', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
  ]);
  repo.commit('edit one', { 'one.txt': 'edited\n' });
  const again = repo.commit('edit one again', { 'one.txt': 'again\n' });
  editPlan(repo, pickAbove(again, 'p1'));
  const wipTip = tip(repo, 'wip');

  const run = repo.stackPlan('apply', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(output(run), /Nothing rewritten/);
  assert.match(output(run), /stack-plan apply -f/);
  assert.equal(tip(repo, 'wip'), wipTip);
});

test('apply moves a branch whose update-ref line moved, with its own commits as a block', (t) => {
  const { repo } = waitingCommit(t);
  editPlan(repo, (lines) =>
    placeAbove(
      lines,
      'update-ref refs/heads/p2',
      (line) => line === 'update-ref refs/heads/p1',
    ),
  );

  applied(repo);

  assert.equal(subjects(repo, 'main..p2'), 'add two');
  assert.equal(subjects(repo, 'p2..p1'), 'add one');
  assert.equal(repo.git('config', '--get', 'stackplan.order').trim(), 'p2 p1');
});

/** `lz` is empty and shares its tip with `p3`, above it in the saved order, so only that order tells the two apart. */
const tiedStack = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
    { branch: 'p3', subject: 'add three', files: { 'three.txt': 'three\n' } },
  ]);
  repo.git('branch', 'lz', 'p3');
  repo.git('config', 'stackplan.order', 'p1 p2 p3 lz');
  return repo;
};

test('apply moves an empty branch sharing its tip with the branch below it down without the commits of that branch, after a preview saved the new order', (t) => {
  const repo = tiedStack(t);
  editPlan(repo, (lines) =>
    placeAbove(
      lines,
      'update-ref refs/heads/lz',
      (line) => line === 'update-ref refs/heads/p2',
    ),
  );

  const preview = repo.stackPlan('preview', '-b', 'main');
  applied(repo);

  assert.equal(preview.status, 0, output(preview));
  assert.match(
    output(preview),
    /lz {2}moves above p1, with no commits of its own/,
  );
  assert.equal(tip(repo, 'lz'), tip(repo, 'p1'));
  assert.equal(subjects(repo, 'lz..p2'), 'add two');
  assert.equal(subjects(repo, 'p2..p3'), 'add three');
});

test('apply moves a branch up past the empty branch sharing its tip, taking its own commits', (t) => {
  const repo = tiedStack(t);
  editPlan(repo, (lines) =>
    placeAbove(
      lines,
      'update-ref refs/heads/lz',
      (line) => line === 'update-ref refs/heads/p3',
    ),
  );

  applied(repo);

  assert.equal(tip(repo, 'lz'), tip(repo, 'p2'));
  assert.equal(subjects(repo, 'lz..p3'), 'add three');
});

test('apply creates a branch named by a new update-ref line, holding the picks above it', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, (lines) =>
    pickAbove(
      waiting,
      'p3',
    )(
      placeAbove(lines, 'update-ref refs/heads/p3', (line) =>
        line.startsWith('# ---- untagged'),
      ),
    ),
  );

  applied(repo);

  assert.equal(subjects(repo, 'p2..p3'), 'more one');
  assert.equal(subjects(repo, 'p3..wip'), 'wip notes');
});

test('apply moves a commit from one stack branch to the end of another when its pick line is added there', (t) => {
  const { repo } = waitingCommit(t);
  const two = tip(repo, 'p2');
  editPlan(repo, pickAbove(two, 'p1'));

  applied(repo);

  assert.equal(subjects(repo, 'main..p1'), 'add two\nadd one');
  assert.equal(subjects(repo, 'p1..p2'), '');
});

test('apply pauses at a stop with its message, and verify after continue counts the commit made there as made at a stop', (t) => {
  const { repo } = waitingCommit(t);
  editPlan(repo, (lines) =>
    placeAbove(
      lines,
      'stop run yarn install',
      (line) => line === 'update-ref refs/heads/p1',
    ),
  );

  const paused = applied(repo);
  assert.match(output(paused), /end of p1: run yarn install/);
  repo.commit('add lockfile', { 'yarn.lock': 'lock\n' });
  const resumed = repo.stackPlan('continue', '-b', 'main');

  assert.equal(resumed.status, 0, output(resumed));
  assert.equal(subjects(repo, 'main..p1'), 'add lockfile\nadd one');
  assert.match(output(resumed), /1 made at stops/);
  assert.match(
    output(resumed),
    /tree matches the pre-rebase tip \S+, apart from files changed at stops: yarn\.lock/,
  );
});

test('apply pauses after a commit a stop after line names in the middle of its branch, so a commit made there lands below the commit above it', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  const one = tip(repo, 'p1');
  addToLayer(repo, 'p1', ['p2'], 'add three', { 'three.txt': 'three\n' });
  editPlan(repo, (lines) =>
    placeAbove(
      lines,
      `stop after ${one.slice(0, 10)} add the lockfile`,
      (line) => line === 'update-ref refs/heads/p1',
    ),
  );

  const paused = applied(repo);
  assert.match(output(paused), /add the lockfile/);
  repo.commit('add lockfile', { 'yarn.lock': 'lock\n' });
  const resumed = repo.stackPlan('continue', '-b', 'main');

  assert.equal(resumed.status, 0, output(resumed));
  assert.equal(subjects(repo, 'main..p1'), 'add three\nadd lockfile\nadd one');
  assert.match(output(resumed), /1 made at stops/);
});

test('apply in short mode moves a commit listed above its own branch to that branch tip, and verify clears its rank', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  const one = tip(repo, 'p1');
  addToLayer(repo, 'p1', ['p2'], 'add three', { 'three.txt': 'three\n' });
  editPlan(repo, pickAbove(one, 'p1'));

  const run = applied(repo);

  assert.equal(subjects(repo, 'main..p1'), 'add one\nadd three');
  assert.equal(subjects(repo, 'p1..p2'), 'add two');
  assert.match(output(run), /tree matches the pre-rebase tip/);
  assert.match(output(run), /1 tip rank cleared/);
});

test('apply in short mode ends a branch with the picks above its update-ref in file order, not history order', (t) => {
  const { repo, waiting } = waitingCommit(t);
  const four = repo.commit('add four', { 'four.txt': 'four\n' });
  editPlan(repo, (lines) =>
    pickAbove(waiting, 'p1')(pickAbove(four, 'p1')(lines)),
  );

  applied(repo);

  assert.equal(subjects(repo, 'main..p1'), 'more one\nadd four\nadd one');
});

test('apply --no-edit pauses before the first pick without opening the editor, todo shows the plan, and continue --no-edit finishes and verifies', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));
  repo.setEnv('GIT_SEQUENCE_EDITOR', 'false');
  const p1Tip = tip(repo, 'p1');

  const paused = applied(repo, '--no-edit');
  assert.match(output(paused), /stack-plan continue --no-edit/);
  assert.equal(tip(repo, 'p1'), p1Tip);
  const todo = repo.stackPlan('todo');
  assert.equal(todo.status, 0, output(todo));
  assert.match(
    todo.stdout,
    new RegExp(`pick ${waiting.slice(0, 7)}\\S* >>> \\[moved\\] more one`),
  );
  assert.match(todo.stdout, /update-ref refs\/heads\/p1/);
  const resumed = repo.stackPlan('continue', '--no-edit', '-b', 'main');

  assert.equal(resumed.status, 0, output(resumed));
  assert.equal(subjects(repo, 'main..p1'), 'more one\nadd one');
  assert.match(output(resumed), /tree matches the pre-rebase tip/);
});

test('apply cherry-picks a commit from outside the stack into the branch its pick line sits in, and verify counts it as adopted', (t) => {
  const { repo } = waitingCommit(t);
  repo.git('checkout', '-q', '--detach', 'main');
  const outside = repo.commit('add side', { 'side.txt': 'side\n' });
  repo.git('checkout', '-q', 'wip');
  editPlan(repo, pickAbove(outside, 'p1'));

  const run = applied(repo);

  assert.equal(subjects(repo, 'main..p1'), 'add side\nadd one');
  assert.match(output(run), /1 adopted/);
  assert.match(
    output(run),
    /apart from files changed by adopted commits: side\.txt/,
  );
});

test('apply folds a fixup! commit into the commit its subject names, with no edit to the plan, and verify counts it as from folds', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
  ]);
  repo.commit('fixup! add one', { 'one.txt': 'one, fixed\n' });
  editPlan(repo, (lines) => lines);

  const run = applied(repo);

  assert.equal(subjects(repo, 'main..p1'), 'add one');
  assert.equal(repo.git('show', 'p1:one.txt'), 'one, fixed\n');
  assert.match(output(run), /from folds/);
});
