import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  addToLayer,
  buildStack,
  editPlan,
  landOnMain,
  makeRepo,
  pickAbove,
  placeAbove,
  planPath,
  type Repo,
  type Run,
} from './stack-plan.fixture.mts';

const output = (run: Run) => `${run.stdout}\n${run.stderr}`;
const tip = (repo: Repo, ref: string) => repo.git('rev-parse', ref).trim();
const planLines = (repo: Repo) =>
  readFileSync(planPath(repo), 'utf8').split('\n');
const isMarker = (line: string) => line.startsWith('# ---- untagged');

/** The line right above `update-ref refs/heads/<branch>` in the plan file. */
const lineAbove = (repo: Repo, branch: string) => {
  const lines = planLines(repo);
  return lines[lines.indexOf(`update-ref refs/heads/${branch}`) - 1];
};

const header = (repo: Repo, prefix: string) =>
  planLines(repo)
    .find((line) => line.startsWith(prefix))
    ?.slice(prefix.length);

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

const run = (repo: Repo, command: string, ...flags: string[]) => {
  const result = repo.stackPlan(command, '-b', 'main', ...flags);
  assert.equal(result.status, 0, output(result));
  return result;
};

test('export writes a commit placed and saved in an earlier round already in its branch section, so only new commits need placing', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));
  run(repo, 'save');

  const exported = run(repo, 'export');

  assert.equal(
    lineAbove(repo, 'p1'),
    `pick ${waiting.slice(0, 10)} >>> [moved] more one`,
  );
  assert.match(output(exported), /2 waiting · 1 placed/);
});

test('export marks a stack commit saved as moving to another branch with >>> [moved] in its new section', (t) => {
  const { repo } = waitingCommit(t);
  const two = tip(repo, 'p2');
  editPlan(repo, pickAbove(two, 'p1'));
  run(repo, 'save');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, 'p1'),
    `pick ${two.slice(0, 10)} >>> [moved] add two`,
  );
});

test('export drops a placement that was edited but never saved, and keeps the edited file as stackplan.txt.bak', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));
  const edited = readFileSync(planPath(repo), 'utf8');

  run(repo, 'export');

  assert.equal(readFileSync(`${planPath(repo)}.bak`, 'utf8'), edited);
  const lines = planLines(repo);
  assert.ok(
    lines.indexOf(`pick ${waiting.slice(0, 10)} more one`) >
      lines.findIndex(isMarker),
    lines.join('\n'),
  );
});

test("export records wip's tip as exported-at and carries the last rebase's pre-rebase line over", (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));
  const beforeRebase = tip(repo, 'wip');
  run(repo, 'apply');

  run(repo, 'export');

  assert.equal(header(repo, '# exported-at: '), tip(repo, 'wip'));
  assert.equal(header(repo, '# pre-rebase: '), beforeRebase);
});

/** `p1` and `p2` are pushed as PR branches, then a review fix is pushed to origin's `p1` alone, as on GitHub. */
const fixPushedBelow = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  repo.addOrigin();
  repo.git('push', '-q', '-u', 'origin', 'main', 'p1', 'p2');
  repo.git('checkout', '-q', '--detach', 'p1');
  repo.commit('address review', { 'review.txt': 'fix\n' });
  repo.git('push', '-q', '-f', 'origin', 'HEAD:refs/heads/p1');
  return repo;
};

test('export tells a branch with a fix on origin to rebase the PR above onto it first, while that PR still sits on the old commits, since sync refuses an origin stack that is not one line', (t) => {
  const repo = fixPushedBelow(t);
  repo.git('checkout', '-q', 'wip');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, 'p1'),
    "# origin: 1 new commit on origin/p1 → rebase p2's PR onto origin/p1 on GitHub first, then stack-plan sync",
  );
});

test('export names sync for a branch with a fix on origin once the PR above sits on it', (t) => {
  const repo = fixPushedBelow(t);
  repo.git('cherry-pick', tip(repo, 'p2'));
  repo.git('push', '-q', '-f', 'origin', 'HEAD:refs/heads/p2');
  repo.git('checkout', '-q', 'wip');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, 'p1'),
    '# origin: 1 new commit on origin/p1 → stack-plan sync',
  );
});

test('export names extract on the mirror line of a __ branch with no copy, and ends the __ block with the other-stacks marker', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
  ]);

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · not extracted → stack-plan extract',
  );
  const lines = planLines(repo);
  const marker = lines.indexOf('# --- Other stacks stop here ---');
  assert.ok(
    lines.indexOf('update-ref refs/heads/__a') < marker &&
      marker < lines.indexOf('update-ref refs/heads/p1'),
    lines.join('\n'),
  );
});

test('export names apply on the mirror line of a __ branch saved in the plan but not yet created, where its copy already exists', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
  ]);
  const waiting = repo.commit('add b', { 'b.txt': 'b\n' });
  repo.git('checkout', '-q', '-b', 'b', 'main');
  repo.commit('add b', { 'b.txt': 'b\n' });
  repo.git('checkout', '-q', 'wip');
  editPlan(repo, (lines) =>
    pickAbove(
      waiting,
      '__b',
    )(
      placeAbove(
        lines,
        'update-ref refs/heads/__b',
        (line) => line === 'update-ref refs/heads/p1',
      ),
    ),
  );
  run(repo, 'save');

  run(repo, 'export');

  assert.ok(
    planLines(repo).includes(
      '# mirror: b · __b not created yet → stack-plan apply',
    ),
    planLines(repo).join('\n'),
  );
});

test('export shows an extracted copy as up to date, then as behind with the extract command once its source gains a commit', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  run(repo, 'extract', '--apply');

  run(repo, 'export');
  assert.equal(lineAbove(repo, '__a'), '# mirror: a · up to date');

  addToLayer(repo, '__a', [], 'more a', { 'a.txt': 'a\nmore\n' });
  run(repo, 'export');
  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · 1 commit behind → stack-plan extract',
  );
});

/** `__a` edits a line next to the one `p0` below it edits, so its extracted copy on main differs from it only in context. */
const copyDiffersInContext = (t: TestContext) => {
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
  run(repo, 'extract', '--apply');
  return repo;
};

test("export shows a copy as up to date when it differs from the source's version only in context, as extract does", (t) => {
  const repo = copyDiffersInContext(t);

  run(repo, 'export');

  assert.equal(lineAbove(repo, '__a'), '# mirror: a · up to date');
});

test('export still names the rebase for a copy on an older base when its commit differs from the source only in context', (t) => {
  const repo = copyDiffersInContext(t);
  repo.git('checkout', '-q', 'main');
  repo.commit('base moves', { 'base.txt': 'base\n' });
  repo.git('checkout', '-q', 'wip');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · on an old main · own commits up to date → stack-plan extract --rebase',
  );
});

test("export says a copy conflicts with its PR's base when GitHub reports the PR as conflicting, even where local git merges it cleanly", (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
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
      mergeable: 'CONFLICTING',
    },
  ]);
  landOnMain(repo, 'unrelated', { 'other.txt': 'other\n' });

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · PR #7 · on an old main · conflicts with main · own commits up to date → stack-plan extract --rebase',
  );
});

test("export says a conflict clears once the PR's base is pushed, where the PR's head already sits on the base's local tip, and marks that push on the base's line", (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: '__b', subject: 'more a', files: { 'a.txt': 'a\nmore\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
  repo.git('push', '-q', '-u', 'origin', 'main', 'a', 'b');
  repo.git('push', '-q', '-f', 'origin', 'main:refs/heads/a');
  repo.git('fetch', '-q', 'origin');
  const pull = (
    number: number,
    head: string,
    base: string,
    mergeable: 'MERGEABLE' | 'CONFLICTING',
  ) => ({
    number,
    headRefName: head,
    headRefOid: tip(repo, head),
    baseRefName: base,
    mergedAt: '',
    mergeCommit: null,
    mergeable,
  });
  repo.setPullRequests('open', [
    pull(7, 'a', 'main', 'MERGEABLE'),
    pull(8, 'b', 'a', 'CONFLICTING'),
  ]);

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__b'),
    '# mirror: b · PR #8 · conflicts with a until a is pushed · up to date',
  );
  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · PR #7 · up to date · 1 commit to push · PR #8 conflicts until this is pushed → git push origin a',
  );
});

test('export names the push of every rebased copy below a PR pushed on top of them, even where no PR conflicts', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: '__b', subject: 'add b', files: { 'a.txt': 'a\nb\n' } },
    { branch: '__c', subject: 'add c', files: { 'a.txt': 'a\nb\nc\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
  repo.git('push', '-q', '-u', 'origin', 'main', 'a', 'b', 'c');
  landOnMain(repo, 'unrelated', { 'other.txt': 'other\n' });
  repo.git('push', '-q', 'origin', 'main');
  run(repo, 'extract', '--rebase', '--apply');
  repo.git('push', '-q', '-f', 'origin', 'c');
  repo.git('fetch', '-q', 'origin');
  const pull = (number: number, head: string, base: string) => ({
    number,
    headRefName: head,
    headRefOid: tip(repo, `origin/${head}`),
    baseRefName: base,
    mergedAt: '',
    mergeCommit: null,
    mergeable: 'MERGEABLE' as const,
  });
  repo.setPullRequests('open', [
    pull(7, 'a', 'main'),
    pull(8, 'b', 'a'),
    pull(9, 'c', 'b'),
  ]);

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__b'),
    '# mirror: b · PR #8 · up to date · only rebased since the last push · PR #9 needs this pushed → git push --force-with-lease origin b',
  );
  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · PR #7 · up to date · only rebased since the last push · PR #9 needs this pushed → git push --force-with-lease origin a',
  );
});

test('export names the push of a copy whose PR sits on an old version of its base PR, and of the copy on it, even where no PR conflicts', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: '__b', subject: 'add b', files: { 'a.txt': 'a\nb\n' } },
    { branch: '__c', subject: 'add c', files: { 'a.txt': 'a\nb\nc\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
  repo.git('push', '-q', '-u', 'origin', 'main', 'a', 'b', 'c');
  landOnMain(repo, 'unrelated', { 'other.txt': 'other\n' });
  repo.git('push', '-q', 'origin', 'main');
  run(repo, 'extract', '--rebase', '--apply');
  repo.git('push', '-q', '-f', 'origin', 'a');
  repo.git('fetch', '-q', 'origin');
  const pull = (number: number, head: string, base: string) => ({
    number,
    headRefName: head,
    headRefOid: tip(repo, `origin/${head}`),
    baseRefName: base,
    mergedAt: '',
    mergeCommit: null,
    mergeable: 'MERGEABLE' as const,
  });
  repo.setPullRequests('open', [
    pull(7, 'a', 'main'),
    pull(8, 'b', 'a'),
    pull(9, 'c', 'b'),
  ]);

  run(repo, 'export');

  assert.equal(lineAbove(repo, '__a'), '# mirror: a · PR #7 · up to date');
  assert.equal(
    lineAbove(repo, '__b'),
    '# mirror: b · PR #8 · up to date · only rebased since the last push · its PR sits on an old a → git push --force-with-lease origin b',
  );
  assert.equal(
    lineAbove(repo, '__c'),
    '# mirror: c · PR #9 · up to date · only rebased since the last push · goes with the push of b → git push --force-with-lease origin c',
  );
});

test('export never takes a local main behind origin for a base whose push the PRs on it need, since no PR pushes main', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
  repo.git('push', '-q', '-u', 'origin', 'main', 'a');
  landOnMain(repo, 'unrelated', { 'other.txt': 'other\n' });
  repo.git('push', '-q', 'origin', 'main');
  run(repo, 'extract', '--rebase', '--apply');
  repo.git('branch', '-f', 'main', 'main~1');
  repo.setPullRequests('open', [
    {
      number: 7,
      headRefName: 'a',
      headRefOid: tip(repo, 'origin/a'),
      baseRefName: 'main',
      mergedAt: '',
      mergeCommit: null,
      mergeable: 'MERGEABLE',
    },
  ]);

  run(repo, 'export');

  assert.doesNotMatch(lineAbove(repo, '__a'), /push of main/);
});

test('export shows a copy on commits whose PR GitHub lists as merged as on landed commits, though main holds another version of them', (t) => {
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

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · no PR · on landed commits · own commits up to date → stack-plan extract',
  );
});

test("export never says a conflict clears once the PR's base is pushed where the local base is only behind origin", (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
  repo.git('push', '-q', '-u', 'origin', 'main', 'a');
  landOnMain(repo, 'unrelated', { 'other.txt': 'other\n' });
  repo.git('push', '-q', 'origin', 'main');
  repo.git('branch', '-f', 'main', 'main~1');
  repo.setPullRequests('open', [
    {
      number: 7,
      headRefName: 'a',
      headRefOid: tip(repo, 'a'),
      baseRefName: 'main',
      mergedAt: '',
      mergeCommit: null,
      mergeable: 'CONFLICTING',
    },
  ]);

  const exported = repo.stackPlan('export', '-b', 'origin/main');

  assert.equal(exported.status, 0, output(exported));
  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · PR #7 · on an old origin/main · conflicts with main · own commits up to date → stack-plan extract --rebase',
  );
});

test('export leaves out how a copy differs from origin when origin only holds older versions of its commits and a rebuild comes first', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
  repo.git('push', '-q', 'origin', 'a');
  repo.git('fetch', '-q', 'origin');
  landOnMain(repo, 'first on main', { 'first.txt': 'first\n' });
  run(repo, 'extract', '--apply', '--rebase');
  landOnMain(repo, 'second on main', { 'second.txt': 'second\n' });

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · no PR · on an old main · own commits up to date → stack-plan extract --rebase',
  );
});

/** `a` is pushed with PR #7, then rebuilt on a newer main and left unpushed, so origin differs from it only by that rebase. */
const rebaseNotPushed = (
  t: TestContext,
  mergeable: 'MERGEABLE' | 'CONFLICTING',
) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
  repo.git('push', '-q', '-u', 'origin', 'main', 'a');
  repo.setPullRequests('open', [
    {
      number: 7,
      headRefName: 'a',
      headRefOid: tip(repo, 'a'),
      baseRefName: 'main',
      mergedAt: '',
      mergeCommit: null,
      mergeable,
    },
  ]);
  landOnMain(repo, 'first on main', { 'first.txt': 'first\n' });
  run(repo, 'extract', '--apply', '--rebase');
  return repo;
};

test('export shortens a copy whose push would only rerun CI to "rebase not pushed", with no command', (t) => {
  const repo = rebaseNotPushed(t, 'MERGEABLE');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · PR #7 · up to date · rebase not pushed',
  );
});

test('export keeps the push for a copy only rebased since the last push while GitHub reports its PR as conflicting', (t) => {
  const repo = rebaseNotPushed(t, 'CONFLICTING');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · PR #7 · conflicts with main · up to date · only rebased since the last push → git push --force-with-lease origin a',
  );
});

/** `branch`, the only layer, gets a new version of its commit 'add a', and wip's commit is replayed onto it. */
const amendLayer = (repo: Repo, branch: string) => {
  const notes = tip(repo, 'wip');
  repo.git('checkout', '-q', '--detach', 'main');
  repo.commit('add a', { 'a.txt': 'a, amended\n' });
  repo.git('branch', '-f', branch, 'HEAD');
  repo.git('cherry-pick', notes);
  repo.git('checkout', '-q', '-B', 'wip');
};

/** `__a` is extracted to `a`, and `a` is pushed. */
const pushedCopy = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.addOrigin();
  run(repo, 'extract', '--apply');
  repo.git('push', '-q', '-u', 'origin', 'main', 'a');
  return repo;
};

test('export names a force push for a copy whose commit was amended after the push, because origin only holds what the copy held before', (t) => {
  const repo = pushedCopy(t);
  amendLayer(repo, '__a');
  run(repo, 'extract', '--apply');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · no PR · up to date · 1 new commit to push · 1 pushed commit changed or dropped locally → git push --force-with-lease origin a',
  );
});

test('export names a force push, not sync, for a stack branch whose commit was amended after the push', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.addOrigin();
  repo.git('push', '-q', '-u', 'origin', 'main', 'p1');
  amendLayer(repo, 'p1');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, 'p1'),
    '# origin: 1 new commit to push · 1 pushed commit changed or dropped locally → git push --force-with-lease origin p1',
  );
});

const REWORDED = 'add a\n\nWith a body line.';

/** `p1`, the only layer, is pushed, so its origin copy holds the commit 'add a' with no body. */
const pushedLayer = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.addOrigin();
  repo.git('push', '-q', '-u', 'origin', 'main', 'p1');
  return repo;
};

test('export names a force push, not sync, for a pushed stack branch whose commit was reworded locally, since sync would take back the old message', (t) => {
  const repo = pushedLayer(t);
  run(repo, 'export');
  const dir = join(repo.dir, '.agent-context/active-work-context/rewords');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.txt'), `reword ${tip(repo, 'p1')}\n${REWORDED}\n`);
  run(repo, 'apply');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, 'p1'),
    '# origin: 1 commit message changed locally → git push --force-with-lease origin p1',
  );
});

test("export still names sync for a stack branch whose commit someone reworded on origin, since the new message is origin's and a force push would drop it", (t) => {
  const repo = pushedLayer(t);
  const clone = repo.cloneOrigin();
  clone.git('checkout', '-q', 'p1');
  clone.git('commit', '-q', '--amend', '-m', REWORDED);
  clone.git('push', '-q', '--force', 'origin', 'p1');
  repo.git('fetch', '-q', 'origin');

  run(repo, 'export');

  assert.match(lineAbove(repo, 'p1'), /^# origin: same files as origin\/p1 → /);
});

test('export reads a pushed branch named like a directory in the tree, which git would take for a path', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'docs/knowledge', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.addOrigin();
  repo.git('push', '-q', '-u', 'origin', 'main', 'docs/knowledge');
  amendLayer(repo, 'docs/knowledge');
  mkdirSync(join(repo.dir, 'docs/knowledge'), { recursive: true });
  writeFileSync(join(repo.dir, 'docs/knowledge/a.md'), 'a\n');

  run(repo, 'export');

  assert.match(
    lineAbove(repo, 'docs/knowledge'),
    /^# origin: .* → git push --force-with-lease origin docs\/knowledge$/,
  );
});

test('export names a look by hand for an amended copy when someone else pushed a fix to it, because a force push would lose the fix', (t) => {
  const repo = pushedCopy(t);
  const clone = repo.cloneOrigin();
  clone.git('checkout', '-q', 'a');
  clone.commit('address review', { 'review.txt': 'fix\n' });
  clone.git('push', '-q', 'origin', 'a');
  repo.git('fetch', '-q', 'origin');
  amendLayer(repo, '__a');
  run(repo, 'extract', '--apply');

  run(repo, 'export');

  assert.match(
    lineAbove(repo, '__a'),
    / → compare by hand: git range-diff origin\/a\.\.\.a$/,
  );
});

test("export names taking origin's commits for a copy moved back behind origin, even though the copy once held them", (t) => {
  const repo = pushedCopy(t);
  const clone = repo.cloneOrigin();
  clone.git('checkout', '-q', 'a');
  clone.commit('address review', { 'review.txt': 'fix\n' });
  clone.git('push', '-q', 'origin', 'a');
  repo.git('fetch', '-q', 'origin');
  repo.git('branch', '-f', 'a', 'origin/a');
  repo.git('branch', '-f', 'a', 'a~1');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · no PR · up to date · 1 new commit on origin/a → git branch -f a origin/a',
  );
});

test("export still shows a copy as behind when its commit shares the source's subject but changes something else", (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
  ]);
  repo.git('checkout', '-q', '--detach', 'main');
  repo.commit('add a', { 'a.txt': 'something else\n' });
  repo.git('branch', 'a');
  repo.git('checkout', '-q', 'wip');

  run(repo, 'export');

  assert.equal(
    lineAbove(repo, '__a'),
    '# mirror: a · 1 commit behind · 1 commit only on a → stack-plan extract',
  );
});

const isUnfinishedMarker = (line: string) =>
  line.startsWith('# ---- unfinished');

test('export writes the unfinished marker right after the last update-ref when no branch is unfinished', (t) => {
  const { repo } = waitingCommit(t);

  run(repo, 'export');

  const lines = planLines(repo);
  const at = lines.findIndex(isUnfinishedMarker);
  assert.equal(lines[at - 2], 'update-ref refs/heads/p2', lines.join('\n'));
  assert.ok(at < lines.findIndex(isMarker), lines.join('\n'));
});

test('export writes the unfinished marker right above the lowest unfinished branch', (t) => {
  const { repo } = waitingCommit(t);
  repo.git('config', 'branch.p2.stackUnfinished', 'true');

  const exported = run(repo, 'export');

  assert.ok(
    isUnfinishedMarker(lineAbove(repo, 'p2')),
    planLines(repo).join('\n'),
  );
  assert.doesNotMatch(output(exported), /not the top block/);
});

test('export warns when an unfinished branch sits below a finished one, because save would mark every branch below the marker', (t) => {
  const { repo } = waitingCommit(t);
  repo.git('config', 'branch.p1.stackUnfinished', 'true');

  const exported = run(repo, 'export');

  assert.ok(
    isUnfinishedMarker(lineAbove(repo, 'p1')),
    planLines(repo).join('\n'),
  );
  assert.match(output(exported), /unfinished branches are not the top block/);
});

const isWaitingMarker = (line: string) => line.startsWith('# ---- waiting');

test('export writes the waiting marker right above the bottom branch when no branch waits', (t) => {
  const { repo } = waitingCommit(t);

  run(repo, 'export');

  assert.ok(isWaitingMarker(lineAbove(repo, 'p1')), planLines(repo).join('\n'));
});

test("export writes the waiting marker after the top waiting branch, with that branch's needs, extractable's reason and its wait note above its update-ref", (t) => {
  const { repo } = waitingCommit(t);
  repo.git('config', 'branch.p2.stackWaiting', 'true');
  repo.git('config', 'branch.p1.stackWaiting', 'true');
  repo.git('config', '--add', 'branch.p2.stackNeeds', 'p1');
  repo.git('config', 'branch.p2.stackBlocked', 'conflicts (as of 2026-12-07)');
  repo.git('config', 'branch.p2.stackWaitFor', 'the review of #12');

  const exported = run(repo, 'export');

  const lines = planLines(repo);
  const at = lines.indexOf('update-ref refs/heads/p2');
  assert.deepEqual(lines.slice(at - 3, at), [
    '# needs: p1',
    '# blocked: conflicts (as of 2026-12-07)',
    'wait the review of #12',
  ]);
  assert.ok(isWaitingMarker(lines[at + 2]), lines.join('\n'));
  assert.doesNotMatch(output(exported), /waiting branches are not one block/);
});

test("export writes each of a branch's accepted findings as an accept line above its update-ref", (t) => {
  const { repo } = waitingCommit(t);
  repo.git('config', 'branch.p2.stackWaitFor', 'the review of #12');
  repo.git(
    'config',
    '--add',
    'branch.p2.stackAccepted',
    'cohesion: on purpose',
  );
  repo.git('config', '--add', 'branch.p2.stackAccepted', 'churn: kept');

  run(repo, 'export');

  const lines = planLines(repo);
  const at = lines.indexOf('update-ref refs/heads/p2');
  assert.deepEqual(lines.slice(at - 3, at), [
    'wait the review of #12',
    'accept cohesion: on purpose',
    'accept churn: kept',
  ]);
  run(repo, 'save', '-n');
});

test('export puts a blank line between the waiting and unfinished markers when no branch sits between them', (t) => {
  const { repo } = waitingCommit(t);
  repo.git('config', 'branch.p1.stackWaiting', 'true');
  repo.git('config', 'branch.p2.stackWaiting', 'true');

  run(repo, 'export');

  const lines = planLines(repo);
  const at = lines.findIndex(isWaitingMarker);
  assert.equal(lines[at + 1], '', lines.join('\n'));
  assert.ok(isUnfinishedMarker(lines[at + 2]), lines.join('\n'));
});

test('export warns when a waiting branch sits above one that does not wait, because save would flag every branch below the marker', (t) => {
  const { repo } = waitingCommit(t);
  repo.git('config', 'branch.p2.stackWaiting', 'true');

  const exported = run(repo, 'export');

  assert.match(output(exported), /waiting branches are not one block/);
});
