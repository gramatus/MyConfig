import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  addToLayer,
  buildStack,
  landOnMain,
  makeRepo,
  planPath,
  type Repo,
  type Run,
} from './stack-plan.fixture.mts';

const output = (run: Run) => `${run.stdout}\n${run.stderr}`;
const tip = (repo: Repo, ref: string) => repo.git('rev-parse', ref).trim();
const parentOf = (repo: Repo, ref: string) => tip(repo, `${ref}^`);

const applied = (repo: Repo, ...flags: string[]) => {
  const run = repo.stackPlan('extract', '--apply', '-b', 'main', ...flags);
  assert.equal(run.status, 0, output(run));
  return run;
};

/** `__lower` adds a file and `__upper` edits it, so upper's commit cannot replay on main without lower's. */
const chainedStack = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    {
      branch: '__lower',
      subject: 'add shared',
      files: { 'shared.txt': 'one\n' },
    },
    {
      branch: '__upper',
      subject: 'edit shared',
      files: { 'shared.txt': 'two\n' },
    },
  ]);
  return repo;
};

const standaloneStack = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  return repo;
};

test('extract without --apply names the command to run and creates no copy', (t) => {
  const repo = standaloneStack(t);

  const check = repo.stackPlan('extract', '-b', 'main');

  assert.equal(check.status, 0, output(check));
  assert.match(output(check), /__a → a {2}new on main/);
  assert.match(output(check), /To do it: stack-plan extract --apply/);
  assert.throws(() => repo.git('rev-parse', '--verify', 'refs/heads/a'));
});

test("extract --apply makes a standalone branch's copy on main from the source's own commits", (t) => {
  const repo = standaloneStack(t);

  applied(repo);

  assert.equal(parentOf(repo, 'a'), tip(repo, 'main'));
  assert.equal(repo.git('show', 'a:a.txt'), 'a\n');
  assert.equal(repo.git('log', '--format=%s', 'main..a').trim(), 'add a');
});

test('extract puts a branch that conflicts on main on the copy of the __ branch it needs, so each copy holds what it needs', (t) => {
  const repo = chainedStack(t);

  applied(repo);

  assert.equal(parentOf(repo, 'upper'), tip(repo, 'lower'));
  assert.equal(parentOf(repo, 'lower'), tip(repo, 'main'));
});

test('extract stacks a branch on the copy of a branch it is declared to need, even without a conflict', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    {
      branch: '__lower',
      subject: 'add lower',
      files: { 'lower.txt': 'lower\n' },
    },
    {
      branch: '__upper',
      subject: 'add upper',
      files: { 'upper.txt': 'upper\n' },
    },
  ]);
  const needs = repo.stackPlan('needs', '__upper', '__lower', '-b', 'main');
  assert.equal(needs.status, 0, output(needs));

  applied(repo);

  assert.equal(parentOf(repo, 'upper'), tip(repo, 'lower'));
});

/** Copies b on a and d on b form one line, and the side copy c sits on a, as a plain PR off the middle would. */
const sideCopyStack = (t: TestContext, top: string, needs: string) => {
  const repo = makeRepo(t);
  buildStack(
    repo,
    ['__a', '__b', '__d', '__c', top].map((branch) => ({
      branch,
      subject: `add ${branch}`,
      files: { [`${branch}.txt`]: `${branch}\n` },
    })),
  );
  for (const copy of ['a', 'b', 'd']) repo.git('branch', copy, `__${copy}`);
  repo.git('checkout', '-q', '-b', 'c', 'a');
  repo.git('cherry-pick', '__c');
  repo.git('checkout', '-q', 'wip');
  const declared = repo.stackPlan('needs', top, needs, '-b', 'main');
  assert.equal(declared.status, 0, output(declared));
  return repo;
};

test('extract puts a new copy on the top of the line above its need, not on the side copy below it in the stack, since a PR stack grows only at its tip', (t) => {
  const repo = sideCopyStack(t, '__e', '__b');

  applied(repo);

  assert.equal(parentOf(repo, 'e'), tip(repo, 'd'));
});

test('extract refuses a new copy whose need has two lines of copies above it, and names the needs line that picks one', (t) => {
  const repo = sideCopyStack(t, '__f', '__a');

  const run = repo.stackPlan('extract', '--apply', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(
    output(run),
    /__f → f {2}b and c both sit on a; to pick the line: stack-plan needs __f __b or __c/,
  );
  assert.throws(() => repo.git('rev-parse', '--verify', 'refs/heads/f'));
});

test('extract refuses a new copy whose needs sit on separate lines of copies, and names the needs line that joins them', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: '__b', subject: 'add b', files: { 'b.txt': 'b\n' } },
    {
      branch: '__c',
      subject: 'edit a and b',
      files: { 'a.txt': 'a\nc\n', 'b.txt': 'b\nc\n' },
    },
  ]);
  repo.git('branch', 'a', '__a');

  const run = repo.stackPlan('extract', '--apply', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(
    output(run),
    /__c → c {2}needs __a, which the line of copies it would sit on leaves out; to join the lines: stack-plan needs __b __a/,
  );
  assert.throws(() => repo.git('rev-parse', '--verify', 'refs/heads/c'));
});

test("extract moves a copy forward with the source's new commits, so its PR needs no force push", (t) => {
  const repo = standaloneStack(t);
  applied(repo);
  const oldTip = tip(repo, 'a');
  addToLayer(repo, '__a', [], 'more a', { 'a.txt': 'a\nmore\n' });

  const run = applied(repo);

  assert.match(output(run), /__a → a {2}\+1 commit/);
  assert.equal(parentOf(repo, 'a'), oldTip);
  assert.doesNotMatch(output(run), /force/);
});

test('extract reports an existing copy with no new source commits as up to date and leaves it alone', (t) => {
  const repo = standaloneStack(t);
  applied(repo);
  const oldTip = tip(repo, 'a');

  const run = applied(repo);

  assert.match(output(run), /__a → a {2}up to date/);
  assert.equal(tip(repo, 'a'), oldTip);
});

const pushed = (repo: Repo, ...copies: string[]) => {
  repo.git('push', '-q', 'origin', ...copies);
  repo.git('fetch', '-q', 'origin');
};

test('extract --apply lists the first push for a new copy', (t) => {
  const repo = standaloneStack(t);
  repo.addOrigin();

  const run = applied(repo);

  assert.match(
    output(run),
    /To bring origin in line:\n {2}git push -u origin a\n/,
  );
});

test('extract --apply lists a plain push for a pushed copy that moved forward', (t) => {
  const repo = standaloneStack(t);
  repo.addOrigin();
  applied(repo);
  pushed(repo, 'a');
  addToLayer(repo, '__a', [], 'more a', { 'a.txt': 'a\nmore\n' });

  const run = applied(repo);

  assert.match(output(run), /\n {2}git push origin a\n/);
});

test('extract --apply lists a plain push for the lower copy and a force push for the rebuilt copy on it', (t) => {
  const repo = chainedStack(t);
  repo.addOrigin();
  applied(repo);
  pushed(repo, 'lower', 'upper');
  addToLayer(repo, '__lower', ['__upper'], 'more lower', {
    'lower.txt': 'more\n',
  });

  const run = applied(repo);

  assert.match(output(run), /\n {2}git push origin lower\n/);
  assert.match(output(run), /\n {2}git push --force-with-lease origin upper\n/);
});

test('extract still lists the push for a copy the last --apply moved and nobody pushed, with or without --apply', (t) => {
  const repo = standaloneStack(t);
  repo.addOrigin();
  applied(repo);
  pushed(repo, 'a');
  addToLayer(repo, '__a', [], 'more a', { 'a.txt': 'a\nmore\n' });
  applied(repo);

  const check = repo.stackPlan('extract', '-b', 'main');
  const again = applied(repo);

  assert.match(output(check), /\n {2}git push origin a\n/);
  assert.match(output(again), /\n {2}git push origin a\n/);
});

test('extract lists no command for a copy that matches origin', (t) => {
  const repo = standaloneStack(t);
  repo.addOrigin();
  applied(repo);
  pushed(repo, 'a');

  const run = applied(repo);

  assert.doesNotMatch(output(run), /To bring origin in line/);
});

const asGitHub = [
  '-c',
  'user.name=GitHub',
  '-c',
  'user.email=noreply@github.com',
];

/** Origin's copy rewritten under a new committer, as GitHub's Update branch leaves it, so only the SHAs differ. */
const rewrittenOnOrigin = (repo: Repo, copy: string, ...rewrite: string[]) => {
  const clone = repo.cloneOrigin();
  clone.git('checkout', '-q', copy);
  clone.git(...asGitHub, ...rewrite);
  clone.git('push', '-q', '--force', 'origin', copy);
  repo.git('fetch', '-q', 'origin');
};

test("extract names taking origin's commits, not a force push, for a copy whose origin holds the same files under other SHAs", (t) => {
  const repo = standaloneStack(t);
  repo.addOrigin();
  applied(repo);
  pushed(repo, 'a');
  rewrittenOnOrigin(repo, 'a', 'commit', '-q', '--amend', '--no-edit');

  const run = applied(repo);

  assert.match(output(run), /\n {2}git branch -f a origin\/a\n/);
  assert.doesNotMatch(output(run), /force-with-lease/);
});

test("extract --rebase names taking origin's commits, not a force push, for a copy GitHub already rebased onto the same main", (t) => {
  const repo = standaloneStack(t);
  repo.addOrigin();
  applied(repo);
  pushed(repo, 'a');
  landOnMain(repo, 'other', { 'other.txt': 'other\n' });
  pushed(repo, 'main');
  rewrittenOnOrigin(repo, 'a', 'rebase', '-q', 'origin/main');

  const run = applied(repo, '--rebase');

  assert.match(output(run), /__a → a {2}rebuilt/);
  assert.match(output(run), /\n {2}git branch -f a origin\/a\n/);
  assert.doesNotMatch(output(run), /force-with-lease/);
});

/** Both copies pushed, then lower squash-merged with a review fix, so no origin commit of it matches main by patch-id, and cut rebuilds upper on main. */
const lowerSquashedWithFix = (t: TestContext) => {
  const repo = chainedStack(t);
  repo.addOrigin();
  applied(repo);
  pushed(repo, 'lower', 'upper');
  landOnMain(repo, 'add shared (#1)', {
    'shared.txt': 'one\n',
    'review.txt': 'fix\n',
  });
  const cut = repo.stackPlan('cut', '__lower', '--apply', '-b', 'main');
  assert.equal(cut.status, 0, output(cut));
  return repo;
};

test("extract lists a force push for a copy rebuilt on main after its lower copy squash-merged, as origin holds only the old lower copy and older versions of the copy's own commits", (t) => {
  const repo = lowerSquashedWithFix(t);

  const run = applied(repo);

  assert.match(output(run), /\n {2}git push --force-with-lease origin upper\n/);
  assert.doesNotMatch(output(run), /compare by hand/);
});

test("extract asks for a look by hand at a copy whose origin holds a fix above the copy's own commits, even where the lower copy below them squash-merged", (t) => {
  const repo = lowerSquashedWithFix(t);
  const clone = repo.cloneOrigin();
  clone.git('checkout', '-q', 'upper');
  clone.commit('address review', { 'shared.txt': 'two, fixed\n' });
  clone.git('push', '-q', 'origin', 'upper');
  repo.git('fetch', '-q', 'origin');

  const run = applied(repo);

  assert.match(
    output(run),
    /\n {2}compare by hand: git range-diff origin\/upper\.\.\.upper\n/,
  );
});

test('extract names no push for a landed copy, which is left for cut', (t) => {
  const repo = standaloneStack(t);
  repo.addOrigin();
  applied(repo);
  landOnMain(repo, 'add a (#1)', { 'a.txt': 'a\n' });

  const run = applied(repo);

  assert.doesNotMatch(output(run), /git push/);
});

test('extract refuses a copy holding a commit the source lacks, names --from-copy, and moves nothing', (t) => {
  const repo = standaloneStack(t);
  applied(repo);
  repo.git('checkout', '-q', 'a');
  repo.commit('address review', { 'review.txt': 'fix\n' });
  repo.git('checkout', '-q', 'wip');
  addToLayer(repo, '__a', [], 'more a', { 'a.txt': 'a\nmore\n' });
  const copyTip = tip(repo, 'a');

  const run = repo.stackPlan('extract', '--apply', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(
    output(run),
    /__a → a {2}has 1 commit neither __a nor main holds/,
  );
  assert.match(output(run), /stack-plan extract --from-copy __a/);
  assert.equal(tip(repo, 'a'), copyTip);
});

test('extract rebuilds a copy without a commit the stack has split, with one half moved to the lower __ branch, and names no --from-copy', (t) => {
  const repo = makeRepo(t);
  repo.commit('initial', { 'README.md': 'readme\n' });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('add lower', { 'lower.txt': 'lower\n' });
  repo.git('branch', '__lower');
  repo.commit('edit lower', { 'lower.txt': 'lower, edited\n' });
  repo.commit('cover both', {
    'lower.test.txt': 'covers lower\n',
    'upper.test.txt': 'covers upper\n',
  });
  repo.git('branch', '__upper');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  applied(repo);
  repo.git('checkout', '-q', '--detach', '__lower');
  repo.commit('cover lower', { 'lower.test.txt': 'covers lower\n' });
  repo.git('branch', '-f', '__lower', 'HEAD');
  repo.commit('edit lower', { 'lower.txt': 'lower, edited\n' });
  repo.commit('cover upper', { 'upper.test.txt': 'covers upper\n' });
  repo.git('branch', '-f', '__upper', 'HEAD');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  repo.git('checkout', '-q', '-B', 'wip');

  const run = applied(repo);

  assert.match(
    output(run),
    /__upper → upper {2}rebuilt on lower, 1 commit dropped as __upper holds it in other commits, \+1 commit/,
  );
  assert.doesNotMatch(output(run), /--from-copy/);
  assert.equal(tip(repo, 'upper~2'), tip(repo, 'lower'));
  assert.equal(
    repo.git('log', '--format=%s', 'main..upper').trim(),
    'cover upper\nedit lower\ncover lower\nadd lower',
  );
  assert.equal(repo.git('show', 'upper:upper.test.txt'), 'covers upper\n');
});

/** `a` holds `__a`'s two commits, and the second has since moved up to `tmp/plant` under a new subject. */
const movedUpStack = (t: TestContext) => {
  const repo = makeRepo(t);
  repo.commit('initial', { 'README.md': 'readme\n' });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('add a', { 'a.txt': 'a\n' });
  repo.commit('test(ci): plant a leak', { 'ci.txt': 'leak\n' });
  repo.git('branch', '__a');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  applied(repo);
  repo.git('checkout', '-q', '--detach', 'main');
  repo.commit('add a', { 'a.txt': 'a\n' });
  repo.git('branch', '-f', '__a', 'HEAD');
  repo.commit('TMP: plant a leak', { 'ci.txt': 'leak\n' });
  repo.git('branch', 'tmp/plant');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  repo.git('checkout', '-q', '-B', 'wip');
  return repo;
};

test('extract names where a copy commit moved up the stack now sits, takes -f to drop it, and names no --from-copy', (t) => {
  const repo = movedUpStack(t);
  const copyTip = tip(repo, 'a');

  const check = repo.stackPlan('extract', '--apply', '-b', 'main');

  assert.equal(check.status, 1, output(check));
  assert.match(
    output(check),
    /__a → a {2}rebuilt, 1 commit dropped as it now sits elsewhere in the stack; -f accepts that they leave a/,
  );
  assert.match(
    output(check),
    /test\(ci\): plant a leak → leaves a; it now sits in tmp\/plant/,
  );
  assert.doesNotMatch(output(check), /--from-copy/);
  assert.equal(tip(repo, 'a'), copyTip);

  applied(repo, '-f');

  assert.equal(repo.git('log', '--format=%s', 'main..a').trim(), 'add a');
});

test('extract drops copy commits moved up the stack where a later one rewrote the lines an earlier one added', (t) => {
  const repo = makeRepo(t);
  repo.commit('initial', { 'README.md': 'readme\n' });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('add a', { 'a.txt': 'a\n' });
  repo.commit('add flag', { 'flag.txt': 'flag\n' });
  repo.commit('describe flag', { 'flag.txt': 'flag, described\n' });
  repo.git('branch', '__a');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  applied(repo);
  repo.git('checkout', '-q', '--detach', 'main');
  repo.commit('add a', { 'a.txt': 'a\n' });
  repo.git('branch', '-f', '__a', 'HEAD');
  repo.commit('add flag', { 'flag.txt': 'flag\n' });
  repo.commit('describe flag', { 'flag.txt': 'flag, described\n' });
  repo.git('branch', 'flag');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  repo.git('checkout', '-q', '-B', 'wip');

  const run = applied(repo, '-f');

  assert.match(
    output(run),
    /__a → a {2}rebuilt, 2 commits dropped as they now sit elsewhere in the stack/,
  );
  assert.match(output(run), /add flag → leaves a; it now sits in flag/);
  assert.equal(repo.git('log', '--format=%s', 'main..a').trim(), 'add a');
});

/** Copies `c` on `a` and `d` on `c`, then `__b` slipped in between `__a` and `__c`, with `__b` needing `__a` and `__c` needing `__b`. */
const slippedInStack = (t: TestContext, withCopyOfB: boolean) => {
  const repo = makeRepo(t);
  repo.commit('initial', { 'README.md': 'readme\n' });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('add a', { 'a.txt': 'a\n' });
  repo.git('branch', '__a');
  repo.commit('edit a in c', { 'a.txt': 'a, c\n' });
  repo.git('branch', '__c');
  repo.commit('edit a in d', { 'a.txt': 'a, d\n' });
  repo.git('branch', '__d');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  applied(repo);
  repo.git('checkout', '-q', '--detach', '__a');
  repo.commit('add b', { 'b.txt': 'b\n' });
  repo.git('branch', '__b');
  repo.commit('edit a in c', { 'a.txt': 'a, c\n' });
  repo.git('branch', '-f', '__c', 'HEAD');
  repo.commit('edit a in d', { 'a.txt': 'a, d\n' });
  repo.git('branch', '-f', '__d', 'HEAD');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  repo.git('checkout', '-q', '-B', 'wip');
  if (withCopyOfB) {
    repo.git('checkout', '-q', '--detach', 'a');
    repo.git('cherry-pick', '__b');
    repo.git('branch', 'b');
    repo.git('checkout', '-q', 'wip');
  }
  for (const [branch, needed] of [
    ['__b', '__a'],
    ['__c', '__b'],
  ]) {
    const declared = repo.stackPlan('needs', branch, needed, '-b', 'main');
    assert.equal(declared.status, 0, output(declared));
  }
  return repo;
};

test('extract puts a new copy into the middle of a line when the copy above it is declared to need it, and rebuilds the copies above', (t) => {
  const repo = slippedInStack(t, false);

  const check = repo.stackPlan('extract', '-b', 'main');
  applied(repo);

  assert.equal(check.status, 0, output(check));
  assert.match(output(check), /__b → b {2}new on a/);
  assert.match(output(check), /__c → c {2}rebuilt on b, which __c now needs/);
  assert.match(output(check), /__d → d {2}rebuilt on c/);
  assert.equal(parentOf(repo, 'b'), tip(repo, 'a'));
  assert.equal(parentOf(repo, 'c'), tip(repo, 'b'));
  assert.equal(parentOf(repo, 'd'), tip(repo, 'c'));
});

test('export names extract for a copy below the copy of a need declared since, and extract lifts it onto that copy', (t) => {
  const repo = slippedInStack(t, true);

  const run = repo.stackPlan('export', '-b', 'main');
  applied(repo);

  assert.equal(run.status, 0, output(run));
  const lines = readFileSync(planPath(repo), 'utf8').split('\n');
  const mirror = lines.find((line) => line.startsWith('# mirror: c ')) ?? '';
  assert.match(
    mirror,
    /^# mirror: c · .*on a, below b, which it now needs.* → stack-plan extract$/,
  );
  assert.equal(parentOf(repo, 'c'), tip(repo, 'b'));
  assert.equal(parentOf(repo, 'd'), tip(repo, 'c'));
});

/** Copies a and b sit on main apart, c's on b, and c is then declared to need a, whose line c's copy is not on. */
const needOnOtherLineStack = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: '__b', subject: 'add b', files: { 'b.txt': 'b\n' } },
    { branch: '__c', subject: 'edit b', files: { 'b.txt': 'b\nc\n' } },
  ]);
  applied(repo);
  assert.equal(parentOf(repo, 'a'), tip(repo, 'main'));
  assert.equal(parentOf(repo, 'c'), tip(repo, 'b'));
  const needs = repo.stackPlan('needs', '__c', '__a', '-b', 'main');
  assert.equal(needs.status, 0, output(needs));
  return repo;
};

test('extract refuses a copy that lacks the copy of a need on another line, and names the needs line that joins them', (t) => {
  const repo = needOnOtherLineStack(t);
  const before = tip(repo, 'c');

  const run = repo.stackPlan('extract', '--apply', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(
    output(run),
    /__c → c {2}lacks a, which it now needs; .*to join the lines: stack-plan needs __b __a/,
  );
  assert.equal(tip(repo, 'c'), before);
});

test('export names extract for a copy that lacks the copy of a need on another line', (t) => {
  const repo = needOnOtherLineStack(t);

  const run = repo.stackPlan('export', '-b', 'main');

  assert.equal(run.status, 0, output(run));
  const lines = readFileSync(planPath(repo), 'utf8').split('\n');
  const mirror = lines.find((line) => line.startsWith('# mirror: c ')) ?? '';
  assert.match(
    mirror,
    /^# mirror: c · .*lacks a, which it now needs.* → stack-plan extract$/,
  );
});

test('extract drops a copy commit moved down to a lower __ branch, though a branch above the source rewrote its lines since', (t) => {
  const repo = makeRepo(t);
  repo.commit('initial', { 'README.md': 'readme\n' });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('add lower', { 'lower.txt': 'lower\n' });
  repo.git('branch', '__lower');
  repo.commit('add upper', { 'upper.txt': 'upper\n' });
  repo.commit('add flag', { 'flag.txt': 'flag\n' });
  repo.git('branch', '__upper');
  repo.commit('rewrite flag', { 'flag.txt': 'flag, rewritten\n' });
  repo.git('branch', 'later');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  applied(repo);
  repo.git('checkout', '-q', '--detach', 'main');
  repo.commit('add lower', { 'lower.txt': 'lower\n' });
  repo.commit('add flag', { 'flag.txt': 'flag\n' });
  repo.git('branch', '-f', '__lower', 'HEAD');
  repo.commit('add upper', { 'upper.txt': 'upper\n' });
  repo.git('branch', '-f', '__upper', 'HEAD');
  repo.commit('rewrite flag', { 'flag.txt': 'flag, rewritten\n' });
  repo.git('branch', '-f', 'later', 'HEAD');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  repo.git('checkout', '-q', '-B', 'wip');

  const run = applied(repo);

  assert.doesNotMatch(output(run), /--from-copy/);
  assert.equal(
    repo.git('log', '--format=%s', 'main..lower').trim(),
    'add flag\nadd lower',
  );
  assert.equal(
    repo.git('log', '--format=%s', 'lower..upper').trim(),
    'add upper',
  );
});

test('extract still names --from-copy for a copy commit the stack holds nowhere, though wip holds the source', (t) => {
  const repo = movedUpStack(t);
  repo.git('checkout', '-q', 'a');
  repo.commit('address review', { 'review.txt': 'fix\n' });
  repo.git('checkout', '-q', 'wip');

  const run = repo.stackPlan('extract', '--apply', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(output(run), /stack-plan extract --from-copy __a/);
});

test('export names extract for a copy holding a commit moved up the stack, and says where it now sits', (t) => {
  const repo = movedUpStack(t);

  const run = repo.stackPlan('export', '-b', 'main');

  assert.equal(run.status, 0, output(run));
  const lines = readFileSync(planPath(repo), 'utf8').split('\n');
  const mirror = lines[lines.indexOf('update-ref refs/heads/__a') - 1];
  assert.match(
    mirror,
    /^# mirror: a · .*1 commit now in tmp\/plant, leaving a.* → stack-plan extract$/,
  );
});

test('extract rebuilds a copy on its lower copy once that lower copy has moved forward', (t) => {
  const repo = chainedStack(t);
  applied(repo);
  addToLayer(repo, '__lower', ['__upper'], 'more lower', {
    'lower.txt': 'more\n',
  });

  const run = applied(repo);

  assert.match(output(run), /__upper → upper {2}rebuilt on lower/);
  assert.equal(parentOf(repo, 'upper'), tip(repo, 'lower'));
  assert.equal(repo.git('show', 'upper:lower.txt'), 'more\n');
});

test("extract rebuilds a copy on its moved lower copy from the source's version of a commit that only conflicts in the copy's own version", (t) => {
  const repo = makeRepo(t);
  const text = (...lines: string[]) => `${lines.join('\n')}\n`;
  const before = ['head', 'x', '}', ''];
  const after = ['a1', 'a2', 'a3'];
  // The inserted block ends in the lines before `turn`, so both versions of the upper commit share a patch-id.
  const inserted = ['set', 'x', '}', ''];
  repo.commit('initial', { 'README.md': 'readme\n' });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('add f', { 'f.txt': text(...before, 'turn', ...after) });
  repo.git('branch', '__lower');
  repo.commit('edit turn', { 'f.txt': text(...before, 'turned', ...after) });
  repo.git('branch', '__upper');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  applied(repo);
  repo.git('checkout', '-q', '--detach', '__lower');
  repo.commit('insert set', {
    'f.txt': text(...before, ...inserted, 'turn', ...after),
  });
  repo.git('branch', '-f', '__lower', 'HEAD');
  repo.commit('edit turn', {
    'f.txt': text(...before, ...inserted, 'turned', ...after),
  });
  repo.git('branch', '-f', '__upper', 'HEAD');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  repo.git('checkout', '-q', '-B', 'wip');

  const run = applied(repo);

  assert.match(output(run), /__upper → upper {2}rebuilt on lower/);
  assert.equal(parentOf(repo, 'upper'), tip(repo, 'lower'));
  assert.equal(
    repo.git('show', 'upper:f.txt'),
    text(...before, ...inserted, 'turned', ...after),
  );
});

test('extract makes a deleted lower copy anew and rebuilds the copy that sat on it', (t) => {
  const repo = chainedStack(t);
  applied(repo);
  repo.git('branch', '-D', 'lower');

  applied(repo);

  assert.equal(parentOf(repo, 'lower'), tip(repo, 'main'));
  assert.equal(parentOf(repo, 'upper'), tip(repo, 'lower'));
});

test('extract tells a landed source to be cut rather than extracting it again', (t) => {
  const repo = standaloneStack(t);
  applied(repo);
  landOnMain(repo, 'add a (#1)', { 'a.txt': 'a\n' });

  const run = applied(repo);

  assert.match(
    output(run),
    /__a → a {2}already in main; to drop it from the stack: stack-plan cut __a/,
  );
});

test('extract makes no copy for a __ branch that needs two copies in separate stacks, since a pull request has one base', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: '__b', subject: 'add b', files: { 'b.txt': 'b\n' } },
    {
      branch: 'p1',
      subject: 'edit a and b',
      files: { 'a.txt': 'a\np1\n', 'b.txt': 'b\np1\n' },
    },
  ]);
  applied(repo);
  const mark = repo.stackPlan('mark', 'p1', '-b', 'main');
  assert.equal(mark.status, 0, output(mark));

  const run = repo.stackPlan('extract', '--apply', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(
    output(run),
    /__p1 → p1 {2}needs __a, __b, whose copies sit in separate stacks/,
  );
  assert.throws(() => repo.git('rev-parse', '--verify', 'refs/heads/p1'));
});

test('extract refuses a __ branch whose unprefixed name is a stack branch above it', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__x', subject: 'add x', files: { 'x.txt': 'x\n' } },
    { branch: 'x', subject: 'add y', files: { 'y.txt': 'y\n' } },
  ]);

  const run = repo.stackPlan('extract', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(output(run), /x is a stack branch too; rename one of them/);
});

test("extract treats a copy kept at its source's tip as a copy after the source gains commits, as mark leaves a PR branch", (t) => {
  const repo = standaloneStack(t);
  repo.git('branch', 'a', '__a');
  const copyTip = tip(repo, 'a');
  addToLayer(repo, '__a', [], 'more a', { 'a.txt': 'a\nmore\n' });

  const run = applied(repo);

  assert.match(output(run), /__a → a {2}\+1 commit/);
  assert.equal(parentOf(repo, 'a'), copyTip);
});

test('extract puts a missing copy with an open PR back at its source tip, so the PR keeps its commits, and tracks its origin branch', (t) => {
  const repo = standaloneStack(t);
  repo.addOrigin();
  applied(repo);
  repo.git('push', '-q', 'origin', 'a');
  repo.git('fetch', '-q', 'origin');
  repo.setPullRequests('open', [
    {
      number: 7,
      headRefName: 'a',
      headRefOid: tip(repo, 'a'),
      baseRefName: 'main',
      mergedAt: '',
      mergeCommit: null,
    },
  ]);
  repo.git('branch', '-D', 'a');

  const run = applied(repo);

  assert.match(
    output(run),
    /__a → a {2}new at __a's tip, so PR #7 keeps its commits/,
  );
  assert.equal(tip(repo, 'a'), tip(repo, '__a'));
  assert.equal(
    repo.git('rev-parse', '--abbrev-ref', 'a@{upstream}').trim(),
    'origin/a',
  );
});

test('extract --from-copy takes a review fix from the copy into its source and keeps it in wip', (t) => {
  const repo = standaloneStack(t);
  applied(repo);
  repo.git('checkout', '-q', 'a');
  repo.commit('address review', { 'review.txt': 'fix\n' });
  repo.git('checkout', '-q', 'wip');

  const run = repo.stackPlan(
    'extract',
    '--from-copy',
    '__a',
    '--apply',
    '-b',
    'main',
  );

  assert.equal(run.status, 0, output(run));
  assert.equal(
    repo.git('log', '--format=%s', 'main..__a').trim(),
    'address review\nadd a',
  );
  assert.equal(repo.git('show', 'wip:review.txt'), 'fix\n');
  assert.equal(repo.git('log', '-1', '--format=%s', 'wip').trim(), 'wip notes');
});

test("extract --from-copy puts the copy's version of a commit in place of the source's when their subjects pair", (t) => {
  const repo = standaloneStack(t);
  applied(repo);
  repo.git('checkout', '-q', '--detach', 'a^');
  repo.commit('add a', { 'a.txt': 'copy version\n' });
  repo.git('branch', '-f', 'a', 'HEAD');
  repo.git('checkout', '-q', 'wip');

  const run = repo.stackPlan(
    'extract',
    '--from-copy',
    '__a',
    '--apply',
    '-b',
    'main',
  );

  assert.equal(run.status, 0, output(run));
  assert.equal(repo.git('log', '--format=%s', 'main..__a').trim(), 'add a');
  assert.equal(repo.git('show', '__a:a.txt'), 'copy version\n');
  assert.equal(repo.git('show', 'wip:a.txt'), 'copy version\n');
});

test("extract leaves a copy alone whose commit differs from the source's only in context lines a branch below the source changed", (t) => {
  const repo = makeRepo(t);
  const original = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
  const edited = (from: string[], at: number) =>
    from.map((line, i) => (i === at - 1 ? `${line}, edited` : line));
  const text = (lines: string[]) => `${lines.join('\n')}\n`;
  repo.commit('initial', { 'f.txt': text(original) });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('edit line 3', { 'f.txt': text(edited(original, 3)) });
  repo.git('branch', 'p0');
  repo.commit('edit line 5', {
    'f.txt': text(edited(edited(original, 3), 5)),
  });
  repo.git('branch', '__a');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  applied(repo);
  const copyTip = tip(repo, 'a');

  const run = applied(repo);

  assert.match(
    output(run),
    /__a → a {2}up to date; 1 commit differs from __a's version only in context/,
  );
  assert.equal(tip(repo, 'a'), copyTip);
});

const REWORDED = 'add a\n\nWith a body line.';
const messageOf = (repo: Repo, ref: string) =>
  repo.git('log', '-1', '--format=%B', ref).trim();

/** A pushed copy of `__a`, whose commit a reword file then gives a body in the stack, keeping its subject. */
const rewordedSource = (t: TestContext) => {
  const repo = standaloneStack(t);
  repo.addOrigin();
  applied(repo);
  pushed(repo, 'a');
  const exported = repo.stackPlan('export', '-b', 'main');
  assert.equal(exported.status, 0, output(exported));
  const dir = join(repo.dir, '.agent-context/active-work-context/rewords');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'a.txt'),
    `reword ${tip(repo, '__a')}\n${REWORDED}\n`,
  );
  const reworded = repo.stackPlan('apply', '-b', 'main');
  assert.equal(reworded.status, 0, output(reworded));
  return repo;
};

test('export names extract for a copy whose commit the source has since reworded, though the copy holds the same changes', (t) => {
  const repo = rewordedSource(t);

  const run = repo.stackPlan('export', '-b', 'main');

  assert.equal(run.status, 0, output(run));
  const lines = readFileSync(planPath(repo), 'utf8').split('\n');
  const mirror = lines[lines.indexOf('update-ref refs/heads/__a') - 1];
  assert.match(
    mirror,
    /^# mirror: a · .*1 commit with an old message → stack-plan extract$/,
  );
});

test("extract --apply gives a copy its source's reworded message, and lists a force push for its pushed copy though no file changed (the message lands on main with the PR)", (t) => {
  const repo = rewordedSource(t);
  const oldTree = tip(repo, 'a^{tree}');

  const run = applied(repo);

  assert.match(
    output(run),
    /__a → a {2}rebuilt, 1 commit given __a's message; needs a force push, for the message only/,
  );
  assert.equal(messageOf(repo, 'a'), REWORDED);
  assert.equal(tip(repo, 'a^{tree}'), oldTree);
  assert.match(output(run), /\n {2}git push --force-with-lease origin a\n/);
});

test("extract lists a force push, not taking origin's commits, for a reworded copy whose origin copy holds the same files with the old message", (t) => {
  const repo = rewordedSource(t);
  applied(repo);

  const check = repo.stackPlan('extract', '-b', 'main');

  assert.equal(check.status, 0, output(check));
  assert.match(output(check), /__a → a {2}up to date/);
  assert.match(output(check), /\n {2}git push --force-with-lease origin a\n/);
  assert.doesNotMatch(output(check), /git branch -f a/);
});

test('extract rebuilds on main a copy left on its lower copy after that lower copy landed and its source was cut', (t) => {
  const repo = chainedStack(t);
  applied(repo);
  const upperBefore = tip(repo, 'upper');
  landOnMain(repo, 'add shared (#1)', { 'shared.txt': 'one\n' });
  const cut = repo.stackPlan('cut', '__lower', '--apply', '-b', 'main');
  assert.equal(cut.status, 0, output(cut));
  // As if the cut's own rebuild had not run, which leaves extract to find the landed commits.
  repo.git('branch', '-f', 'upper', upperBefore);

  const run = applied(repo);

  assert.match(output(run), /__upper → upper {2}rebuilt.*off landed commits/);
  assert.equal(parentOf(repo, 'upper'), tip(repo, 'main'));
  assert.equal(repo.git('show', 'upper:shared.txt'), 'two\n');
});

test("extract rebuilds on main a copy left on a squash-merged branch whose own commit differs from the source's only in context", (t) => {
  const repo = makeRepo(t);
  const original = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
  const edited = (from: string[], at: number) =>
    from.map((line, i) => (i === at - 1 ? `${line}, edited` : line));
  const text = (lines: string[]) => `${lines.join('\n')}\n`;
  repo.commit('initial', { 'f.txt': text(original) });
  repo.git('checkout', '-q', '-b', 'a');
  // The second lower commit rewrites the first, so the first alone does not merge into main.
  repo.commit('lower one', { 'g.txt': 'one\n' });
  repo.commit('lower two', { 'g.txt': 'two\n' });
  repo.commit('edit line 5', { 'f.txt': text(edited(original, 5)) });
  repo.git('checkout', '-q', 'main');
  repo.commit('lower (#1)', {
    'g.txt': 'two\n',
    'f.txt': text(edited(original, 3)),
  });
  repo.git('checkout', '-q', '-b', 'wip');
  const sourceVersion = text(edited(edited(original, 3), 5));
  repo.commit('edit line 5', { 'f.txt': sourceVersion });
  repo.git('branch', '__a');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });

  const run = applied(repo);

  assert.match(
    output(run),
    /__a → a {2}rebuilt on main, off landed commits, 1 commit replaced by __a's version/,
  );
  assert.equal(parentOf(repo, 'a'), tip(repo, 'main'));
  assert.equal(repo.git('show', 'a:f.txt'), sourceVersion);
});

test('extract rebuilds on main a copy left on a squash-merged branch whose lines main has since edited again', (t) => {
  const repo = makeRepo(t);
  repo.commit('initial', { 'g.txt': 'one\n' });
  repo.git('checkout', '-q', '-b', 'a');
  repo.commit('lower', { 'g.txt': 'two\n' });
  repo.commit('add a', { 'a.txt': 'a\n' });
  repo.git('checkout', '-q', 'main');
  repo.commit('lower (#1)', { 'g.txt': 'two\n' });
  repo.commit('rewrite g (#2)', { 'g.txt': 'three\n' });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('add a', { 'a.txt': 'a\n' });
  repo.git('branch', '__a');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });

  const run = applied(repo);

  assert.match(output(run), /__a → a {2}rebuilt on main, off landed commits/);
  assert.equal(parentOf(repo, 'a'), tip(repo, 'main'));
  assert.equal(repo.git('show', 'a:g.txt'), 'three\n');
});

/** Copy `a` sits on 'lower', whose squash on main carries a review fix the copy lacks, so no content check finds it landed. */
const onReviewedSquash = (t: TestContext) => {
  const repo = makeRepo(t);
  repo.commit('initial', { 'g.txt': 'one\n' });
  repo.git('checkout', '-q', '-b', 'a');
  repo.commit('lower', { 'g.txt': 'two\n' });
  repo.commit('add a', { 'a.txt': 'a\n' });
  repo.git('checkout', '-q', 'main');
  const squash = repo.commit('lower (#1)', { 'g.txt': 'two, reviewed\n' });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('add a', { 'a.txt': 'a\n' });
  repo.git('branch', '__a');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  repo.addOrigin();
  return { repo, squash };
};

test("extract rebuilds on main a copy left on commits whose PR GitHub lists as merged, though main's version of them differs", (t) => {
  const { repo, squash } = onReviewedSquash(t);
  repo.setPullRequests('merged', [
    {
      number: 1,
      headRefName: 'lower',
      headRefOid: '1'.repeat(40),
      baseRefName: 'main',
      mergedAt: '2026-12-17T12:00:00Z',
      mergeCommit: { oid: squash },
      commits: [{ oid: '2'.repeat(40), messageHeadline: 'lower' }],
    },
  ]);

  const run = applied(repo);

  assert.match(output(run), /__a → a {2}rebuilt on main, off landed commits/);
  assert.equal(parentOf(repo, 'a'), squash);
  assert.equal(repo.git('show', 'a:g.txt'), 'two, reviewed\n');
});

test('extract leaves a copy on commits main holds in another version alone, as a finding, while GitHub lists no merged PR holding them', (t) => {
  const { repo } = onReviewedSquash(t);
  const before = tip(repo, 'a');

  const run = repo.stackPlan('extract', '--apply', '-b', 'main');

  assert.doesNotMatch(output(run), /off landed commits/);
  assert.equal(tip(repo, 'a'), before);
});

test('extract rebuilds a copy on main onto the copy of a lower __ branch its source has since come to need', (t) => {
  const repo = standaloneStack(t);
  applied(repo);
  repo.git('checkout', '-q', '-B', 'wip', 'main');
  repo.commit('add shared', { 'shared.txt': 'one\n' });
  repo.git('branch', '__fix');
  repo.commit('add a', { 'a.txt': 'a\n' });
  repo.commit('edit shared', { 'shared.txt': 'two\n' });
  repo.git('branch', '-f', '__a');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });

  const run = applied(repo);

  assert.match(output(run), /__fix → fix {2}new on main/);
  assert.match(output(run), /__a → a {2}rebuilt on fix, which __a now needs/);
  assert.equal(tip(repo, 'a~2'), tip(repo, 'fix'));
  assert.equal(repo.git('show', 'a:shared.txt'), 'two\n');
});

/**
 * Copies b, c and a form one line, built when __b and __c sat below __a; __a is now at the bottom, and its old commit's pipe.txt hunk moved into __b's.
 * __a also adds a line right after that hunk, so merging the old commit onto __c conflicts though __c holds it.
 */
const reorderedLineStack = (t: TestContext) => {
  const repo = makeRepo(t);
  repo.commit('initial', {
    'README.md': 'readme\n',
    'pipe.txt': 'plan\nexit\nnext\n',
  });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('show errors', { 'show.txt': 'show\n' });
  repo.git('branch', 'b');
  repo.commit('add checks', { 'checks.txt': 'checks\n' });
  repo.git('branch', 'c');
  repo.commit('clear findings', {
    'target.txt': 'target\n',
    'pipe.txt': 'plan\nexit quoted\nnext\n',
  });
  repo.git('branch', 'a');
  repo.git('checkout', '-q', '-B', 'wip', 'main');
  repo.commit('clear target finding', {
    'target.txt': 'target\n',
    'pipe.txt': 'plan\nexit\nleak\nnext\n',
  });
  repo.git('branch', '__a');
  repo.commit('show errors', {
    'show.txt': 'show\n',
    'pipe.txt': 'plan\nexit quoted\nleak\nnext\n',
  });
  repo.git('branch', '__b');
  repo.commit('add checks', { 'checks.txt': 'checks\n' });
  repo.git('branch', '__c');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });
  for (const [branch, needed] of [
    ['__b', '__a'],
    ['__c', '__b'],
  ]) {
    const declared = repo.stackPlan('needs', branch, needed, '-b', 'main');
    assert.equal(declared.status, 0, output(declared));
  }
  return repo;
};

test('extract rebuilds a line of copies built in an older stack order in the current order, and names no --from-copy', (t) => {
  const repo = reorderedLineStack(t);

  const run = applied(repo);

  assert.match(
    output(run),
    /__a → a {2}rebuilt on main, off c, whose source sits above it, 1 commit dropped as __c holds it in other commits, \+1 commit/,
  );
  assert.doesNotMatch(output(run), /--from-copy/);
  assert.equal(parentOf(repo, 'a'), tip(repo, 'main'));
  assert.equal(
    repo.git('log', '--format=%s', 'main..a').trim(),
    'clear target finding',
  );
  assert.equal(parentOf(repo, 'b'), tip(repo, 'a'));
  assert.equal(
    repo.git('show', 'b:pipe.txt'),
    'plan\nexit quoted\nleak\nnext\n',
  );
  // c sat inside the old a, which must not count as c sitting on a.
  assert.equal(parentOf(repo, 'c'), tip(repo, 'b'));
});

test('export names extract for a copy built on the copy of a higher __ branch', (t) => {
  const repo = reorderedLineStack(t);

  const run = repo.stackPlan('export', '-b', 'main');

  assert.equal(run.status, 0, output(run));
  const lines = readFileSync(planPath(repo), 'utf8').split('\n');
  const mirror = lines[lines.indexOf('update-ref refs/heads/__a') - 1];
  assert.match(
    mirror,
    /^# mirror: a · .*on c, whose source sits above it.* → stack-plan extract$/,
  );
});

test('extract --from-copy refuses a copy built on the copy of a higher __ branch, and names extract', (t) => {
  const repo = reorderedLineStack(t);
  const wipTip = tip(repo, 'wip');

  const run = repo.stackPlan('extract', '--from-copy', '__a', '-b', 'main');

  assert.notEqual(run.status, 0, output(run));
  assert.match(
    output(run),
    /a sits on c, the copy of a __ branch above it, as built in an older stack order; to rebuild the line: stack-plan extract/,
  );
  assert.equal(tip(repo, 'wip'), wipTip);
});

test('extract --from-copy refuses when the branch above would conflict with the copy commit it takes, names -f, and rewrites nothing', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: 'p1', subject: 'edit a', files: { 'a.txt': 'a, p1\n' } },
  ]);
  applied(repo);
  repo.git('checkout', '-q', 'a');
  repo.commit('address review', { 'a.txt': 'a, fixed\n' });
  repo.git('checkout', '-q', 'wip');
  const wipTip = tip(repo, 'wip');

  const run = repo.stackPlan(
    'extract',
    '--from-copy',
    '__a',
    '--apply',
    '-b',
    'main',
  );

  assert.equal(run.status, 1, output(run));
  assert.match(output(run), /1 conflict, in 1 of \d+ picks/);
  assert.match(
    output(run),
    /Nothing rewritten\. To take them anyway: stack-plan extract --from-copy __a --apply -f/,
  );
  assert.equal(tip(repo, 'wip'), wipTip);
});

test('extract --rebase rebuilds a copy left on an older main onto its current tip', (t) => {
  const repo = standaloneStack(t);
  applied(repo);
  landOnMain(repo, 'unrelated', { 'other.txt': 'other\n' });

  const plain = applied(repo);
  assert.match(output(plain), /__a → a {2}up to date/);
  const rebased = applied(repo, '--rebase');

  assert.match(output(rebased), /__a → a {2}rebuilt/);
  assert.equal(parentOf(repo, 'a'), tip(repo, 'main'));
});
