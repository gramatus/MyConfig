import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

const succeed = (repo: Repo, ...args: string[]) => {
  const run = repo.stackPlan(...args, '-b', 'main');
  assert.equal(run.status, 0, output(run));
  return output(run);
};

const tip = (repo: Repo, ref: string) => repo.git('rev-parse', ref).trim();
const messageOf = (repo: Repo, ref: string) =>
  repo.git('log', '-1', '--format=%B', ref).trim();
const rewordNote = (repo: Repo, sha: string) => {
  try {
    return repo
      .git('notes', '--ref=refs/notes/stackplan-reword', 'show', sha)
      .trim();
  } catch {
    return '';
  }
};

const NEW_MESSAGE = 'add the first file\n\nWith a body line.';

/** Two branches with a file each, wip's own commit on top, and an exported plan. */
const stack = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  succeed(repo, 'export');
  return repo;
};

/** Writes a reword file as an agent would, and returns its path. */
const writeReword = (repo: Repo, sha: string, message = NEW_MESSAGE) => {
  const dir = join(repo.dir, '.agent-context/active-work-context/rewords');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'one.txt');
  writeFileSync(path, `reword ${sha}\n${message}\n`);
  return path;
};

test('apply gives a stack commit the message its reword file holds, keeps its tree and the commits above it, and verify counts it as from folds', (t) => {
  const repo = stack(t);
  const one = tip(repo, 'p1');
  const file = writeReword(repo, one);

  const applied = succeed(repo, 'apply');

  assert.equal(messageOf(repo, 'p1'), NEW_MESSAGE);
  assert.equal(tip(repo, 'p1^{tree}'), tip(repo, `${one}^{tree}`));
  assert.equal(
    repo.git('log', '--format=%s', 'p1..wip').trim(),
    'wip notes\nadd two',
  );
  assert.match(applied, /1 from folds/);
  assert.match(applied, /tree matches the pre-rebase tip/);
  assert.equal(existsSync(file), false);
});

test('verify clears the reword note once the commit carries the new message, so the next apply rewords nothing', (t) => {
  const repo = stack(t);
  writeReword(repo, tip(repo, 'p1'));

  const applied = succeed(repo, 'apply');

  assert.match(applied, /1 reword cleared/);
  assert.equal(rewordNote(repo, tip(repo, 'p1')), '');
  succeed(repo, 'export');
  assert.match(succeed(repo, 'apply'), /nothing to move/);
});

test('preview saves the reword as a note on its commit, deletes the file, lists the new subject and rewrites nothing', (t) => {
  const repo = stack(t);
  const one = tip(repo, 'p1');
  const wipTip = tip(repo, 'wip');
  const file = writeReword(repo, one);

  const previewed = succeed(repo, 'preview');

  assert.equal(rewordNote(repo, one), NEW_MESSAGE);
  assert.equal(existsSync(file), false);
  assert.match(previewed, /reword\s+\S+\s+add one\n\s+→\s+add the first file/);
  assert.match(previewed, /all \d+ picks apply cleanly in memory/);
  assert.equal(tip(repo, 'wip'), wipTip);
});

test('preview -n previews the reword from the file, and leaves the file and writes no note', (t) => {
  const repo = stack(t);
  const one = tip(repo, 'p1');
  const file = writeReword(repo, one);

  const previewed = succeed(repo, 'preview', '-n');

  assert.match(previewed, /→\s+add the first file/);
  assert.equal(existsSync(file), true);
  assert.equal(rewordNote(repo, one), '');
});

test('save finds the commit by its unique subject when a rebase since the file was written left the SHA on the old commit', (t) => {
  const repo = stack(t);
  const one = tip(repo, 'p1');
  writeReword(repo, one);
  repo.setEnv('GIT_COMMITTER_DATE', '2001-01-01T00:00:00Z');
  repo.git('rebase', '-q', '--force-rebase', 'main');
  assert.notEqual(tip(repo, 'p1'), one);
  succeed(repo, 'export');

  succeed(repo, 'apply');

  assert.equal(messageOf(repo, 'p1'), NEW_MESSAGE);
});

test('save refuses a reword file naming a commit outside the stack, and keeps the file', (t) => {
  const repo = stack(t);
  const file = writeReword(repo, tip(repo, 'main'));

  const run = repo.stackPlan('save', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(
    output(run),
    /rewords\/one\.txt: \S+ is not in main\.\.wip, and no commit there has its subject/,
  );
  assert.equal(existsSync(file), true);
});

test('save refuses a reword file with no message below its first line', (t) => {
  const repo = stack(t);
  writeReword(repo, tip(repo, 'p1'), '');

  const run = repo.stackPlan('save', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(output(run), /rewords\/one\.txt: the new message .* is empty/);
});

test('export shows a saved reword of a commit that stays in its branch as a comment naming the new subject', (t) => {
  const repo = stack(t);
  const one = tip(repo, 'p1');
  writeReword(repo, one);
  succeed(repo, 'save');

  succeed(repo, 'export');

  assert.match(
    readFileSync(planPath(repo), 'utf8'),
    new RegExp(
      `^# reword ${one.slice(0, 10)} add one → add the first file$`,
      'm',
    ),
  );
});

test('apply in full mode rewords a commit in the bottom branch and export then marks its pick line until verify clears it', (t) => {
  const repo = stack(t);
  repo.git('config', 'stackplan.mode', 'full');
  succeed(repo, 'export');
  const one = tip(repo, 'p1');
  writeReword(repo, one);
  succeed(repo, 'save');
  succeed(repo, 'export');
  assert.match(
    readFileSync(planPath(repo), 'utf8'),
    new RegExp(`^pick ${one.slice(0, 10)} >>> \\[reword\\] add one$`, 'm'),
  );

  succeed(repo, 'apply');

  assert.equal(messageOf(repo, 'p1'), NEW_MESSAGE);
  assert.equal(rewordNote(repo, tip(repo, 'p1')), '');
});

test('restore puts back a reword note the snapshot recorded', (t) => {
  const repo = stack(t);
  const one = tip(repo, 'p1');
  writeReword(repo, one);
  succeed(repo, 'save');
  succeed(repo, 'snapshot');

  repo.git('notes', '--ref=refs/notes/stackplan-reword', 'remove', one);
  succeed(repo, 'restore');

  assert.equal(rewordNote(repo, one), NEW_MESSAGE);
});
