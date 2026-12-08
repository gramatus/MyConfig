import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  buildStack,
  landOnMain,
  makeRepo,
  type Repo,
  type Run,
} from './stack-plan.fixture.mts';

const output = (run: Run) => `${run.stdout}\n${run.stderr}`;
const tip = (repo: Repo, ref: string) => repo.git('rev-parse', ref).trim();

type Report = {
  chains: {
    moveConflict: string | null;
    members: {
      name: string;
      needs: string[];
      start: string | null;
      replay: string | null;
    }[];
  }[];
  blocked: { name: string; reason: string }[];
  untested: string[];
};

const report = (repo: Repo, ...flags: string[]): Report => {
  const run = repo.stackPlan('extractable', '--json', '-b', 'main', ...flags);
  assert.equal(run.status, 0, output(run));
  return JSON.parse(run.stdout) as Report;
};

const chainNames = (result: Report) =>
  result.chains.map((chain) => chain.members.map((member) => member.name));

/** `p1` adds one.txt, `p2` adds two.txt, and `p3` edits one.txt, so p3 cannot replay on main without p1. */
const needyStack = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
    { branch: 'p3', subject: 'edit one', files: { 'one.txt': 'one\nthree\n' } },
  ]);
  return repo;
};

test('extractable lists a branch that replays on main alone, and chains a branch with the one below it that its conflict needs', (t) => {
  const repo = needyStack(t);

  const result = report(repo);

  assert.deepEqual(chainNames(result), [['p1', 'p3'], ['p2']]);
  assert.deepEqual(result.chains[0].members[1].needs, ['p1']);
  assert.ok(result.chains.every((chain) => chain.moveConflict === null));
  assert.deepEqual(result.blocked, []);
});

test("extractable's replay commit for a branch holds its change on main, for checking that it builds there", (t) => {
  const repo = needyStack(t);

  const replay = report(repo).chains[1].members[0].replay!;

  assert.equal(tip(repo, `${replay}^`), tip(repo, 'main'));
  assert.equal(repo.git('show', `${replay}:two.txt`), 'two\n');
  assert.throws(() => repo.git('show', `${replay}:one.txt`));
});

test('extractable ends with the mark line for every candidate, and changes nothing', (t) => {
  const repo = needyStack(t);
  const wipTip = tip(repo, 'wip');

  const run = repo.stackPlan('extractable', '-b', 'main');

  assert.equal(run.status, 0, output(run));
  assert.match(output(run), /To mark them: stack-plan mark p1 p2 p3/);
  assert.equal(tip(repo, 'wip'), wipTip);
});

test('extractable blocks a branch that conflicts with main itself, since no branch below can help it', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'edit readme', files: { 'README.md': 'p1\n' } },
  ]);
  landOnMain(repo, 'edit readme on main', { 'README.md': 'main\n' });

  const result = report(repo);

  assert.deepEqual(result.blocked, [
    { name: 'p1', reason: 'conflicts with main itself (README.md)' },
  ]);
});

const blockedReason = (repo: Repo, branch: string) => {
  try {
    return repo.git('config', '--get', `branch.${branch}.stackBlocked`).trim();
  } catch {
    return '';
  }
};

test('extractable keeps a dated reason for a waiting branch that cannot leave, and clears it from one that can', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'edit readme', files: { 'README.md': 'p1\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  landOnMain(repo, 'edit readme on main', { 'README.md': 'main\n' });
  repo.git('config', 'branch.p1.stackWaiting', 'true');
  repo.git('config', 'branch.p2.stackWaiting', 'true');
  repo.git('config', 'branch.p2.stackBlocked', 'stale (as of 2026-01-01)');

  report(repo);

  assert.match(
    blockedReason(repo, 'p1'),
    /^conflicts with main itself \(README\.md\) \(as of \d{4}-\d{2}-\d{2}\)$/,
  );
  assert.equal(blockedReason(repo, 'p2'), '');
});

test('extractable --upto flags every branch it tests as waiting, and keeps the reason for one that cannot leave', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'edit readme', files: { 'README.md': 'p1\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  landOnMain(repo, 'edit readme on main', { 'README.md': 'main\n' });

  report(repo, '--upto', 'p1');

  assert.equal(
    repo.git('config', '--get', 'branch.p1.stackWaiting').trim(),
    'true',
  );
  assert.throws(() => repo.git('config', '--get', 'branch.p2.stackWaiting'));
  assert.match(blockedReason(repo, 'p1'), /^conflicts with main itself/);
});

test('extractable keeps no reason for a branch that does not wait', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'edit readme', files: { 'README.md': 'p1\n' } },
  ]);
  landOnMain(repo, 'edit readme on main', { 'README.md': 'main\n' });

  report(repo);

  assert.equal(blockedReason(repo, 'p1'), '');
});

test('extractable chains a branch that renames a file with the one below it that edited the file under its old name, rather than blaming main', (t) => {
  const repo = makeRepo(t);
  repo.commit('initial', { 'old.txt': 'one\ntwo\nthree\nfour\nfive\nsix\n' });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('edit old', { 'old.txt': 'one\nTWO\nthree\nfour\nfive\nsix\n' });
  repo.git('branch', 'p1');
  repo.git('mv', 'old.txt', 'new.txt');
  repo.commit('rename and edit', {
    'new.txt': 'one\nTWO\nTHREE\nfour\nfive\nsix\n',
  });
  repo.git('branch', 'p2');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });

  const result = report(repo);

  assert.deepEqual(result.blocked, []);
  assert.deepEqual(chainNames(result), [['p1', 'p2']]);
  assert.deepEqual(result.chains[0].members[1].needs, ['p1']);
});

test('extractable leaves out a branch below that changes the conflicting file but that the replay does without', (t) => {
  const repo = makeRepo(t);
  repo.commit('initial', { 'f.txt': '1\n2\n3\n4\n5\n6\n7\n8\n' });
  repo.git('checkout', '-q', '-b', 'wip');
  repo.commit('edit the end', { 'f.txt': '1\n2\n3\n4\n5\n6\n7\nEIGHT\n' });
  repo.git('branch', 'p1');
  repo.commit('edit the start', {
    'f.txt': 'ONE\n2\n3\n4\n5\n6\n7\nEIGHT\n',
  });
  repo.git('branch', 'p2');
  repo.commit('rewrite the start', {
    'f.txt': 'UNO\n2\n3\n4\n5\n6\n7\nEIGHT\n',
  });
  repo.git('branch', 'p3');
  repo.commit('wip notes', { 'notes.txt': 'notes\n' });

  const result = report(repo);

  assert.deepEqual(chainNames(result), [['p1'], ['p2', 'p3']]);
  assert.deepEqual(result.chains[1].members[1].needs, ['p2']);
});

test('extractable blocks a branch that needs a PR branch below it, and names the mark line that would let it stack there', (t) => {
  const repo = needyStack(t);
  repo.addOrigin();
  repo.setPullRequests('open', [
    {
      number: 7,
      headRefName: 'p1',
      headRefOid: tip(repo, 'p1'),
      baseRefName: 'main',
      mergedAt: '',
      mergeCommit: null,
    },
  ]);

  const result = report(repo);

  assert.deepEqual(result.blocked, [
    {
      name: 'p3',
      reason: 'needs p1 (one.txt); to stack on it: stack-plan mark p1',
    },
  ]);
  assert.deepEqual(chainNames(result), [['p2']]);
});

test('extractable --upto tests only the branches up to the one named, and lists the rest as untested', (t) => {
  const repo = needyStack(t);

  const result = report(repo, '--upto', 'p2');

  assert.deepEqual(chainNames(result), [['p1'], ['p2']]);
  assert.deepEqual(result.untested, ['p3']);
});

/** `__a` and `__b` are extracted onto main as separate copies, and `p1` edits both their files. */
const twoCopiesStack = (t: TestContext) => {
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
  const extract = repo.stackPlan('extract', '--apply', '-b', 'main');
  assert.equal(extract.status, 0, output(extract));
  return repo;
};

test('extractable blocks a branch that needs __ branches whose copies sit in separate stacks, since a pull request has one base', (t) => {
  const repo = twoCopiesStack(t);

  const result = report(repo);

  assert.deepEqual(result.blocked, [
    {
      name: 'p1',
      reason:
        'needs __a, __b, whose copies sit in separate stacks, and a pull request has one base',
    },
  ]);
  assert.deepEqual(chainNames(result), []);
});

test('extractable chains a branch onto __ branches whose copies sit in one stack, though nothing in the text links them', (t) => {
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
  // The need puts b's copy on a's copy; clearing it leaves the copy there.
  assert.equal(repo.stackPlan('needs', '__b', '__a', '-b', 'main').status, 0);
  const extract = repo.stackPlan('extract', '--apply', '-b', 'main');
  assert.equal(extract.status, 0, output(extract));
  assert.equal(
    repo.stackPlan('needs', '__b', '--clear', '-b', 'main').status,
    0,
  );
  assert.equal(repo.git('merge-base', 'a', 'b').trim(), tip(repo, 'a'));

  const result = report(repo);

  assert.deepEqual(result.blocked, []);
  assert.deepEqual(chainNames(result), [['__a', '__b', 'p1']]);
});

test('extractable starts a branch on the top of the line above its need, as extract would put it, not on the side copy below it in the stack', (t) => {
  const repo = makeRepo(t);
  buildStack(
    repo,
    ['__a', '__b', '__d', '__c', 'p1'].map((branch) => ({
      branch,
      subject: `add ${branch}`,
      files: { [`${branch}.txt`]: `${branch}\n` },
    })),
  );
  // Copies b on a and d on b form one line, and c sits on a, as a plain PR off the middle would.
  for (const copy of ['a', 'b', 'd']) repo.git('branch', copy, `__${copy}`);
  repo.git('checkout', '-q', '-b', 'c', 'a');
  repo.git('cherry-pick', '__c');
  repo.git('checkout', '-q', 'wip');
  assert.equal(repo.stackPlan('needs', 'p1', '__b', '-b', 'main').status, 0);

  const member = report(repo)
    .chains.flatMap((chain) => chain.members)
    .find((candidate) => candidate.name === 'p1')!;

  const startFiles = repo.git('ls-tree', '--name-only', member.start!);
  assert.match(startFiles, /^__d\.txt$/m);
  assert.doesNotMatch(startFiles, /^__c\.txt$/m);
});

/** `__a` is extracted onto main, `p1` stands alone, and `p2` edits both their files. */
const separateLinesStack = (t: TestContext) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    {
      branch: 'p2',
      subject: 'edit a and one',
      files: { 'a.txt': 'a\np2\n', 'one.txt': 'one\np2\n' },
    },
  ]);
  repo.git('branch', 'a', '__a');
  return repo;
};

test('extractable blocks a branch whose needs sit on separate lines of copies, and names the needs line that joins them', (t) => {
  const repo = separateLinesStack(t);

  const result = report(repo);

  assert.deepEqual(result.blocked, [
    {
      name: 'p2',
      reason:
        'needs __a, which the line of copies it would sit on leaves out; to join the lines: stack-plan needs p1 __a',
    },
  ]);
});

test('extractable replays a branch on one line once the needs line it named joins the lines', (t) => {
  const repo = separateLinesStack(t);
  const needs = repo.stackPlan('needs', 'p1', '__a', '-b', 'main');
  assert.equal(needs.status, 0, output(needs));

  const result = report(repo);

  const p2 = result.chains
    .flatMap((chain) => chain.members)
    .find((member) => member.name === 'p2')!;
  assert.deepEqual(result.blocked, []);
  assert.equal(repo.git('show', `${p2.replay}:a.txt`), 'a\np2\n');
});

test('extractable counts a __ branch as already marked, and chains a branch that needs it onto it', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: '__a', subject: 'add a', files: { 'a.txt': 'a\n' } },
    { branch: 'p1', subject: 'edit a', files: { 'a.txt': 'a\np1\n' } },
  ]);

  const run = repo.stackPlan('extractable', '-b', 'main');

  assert.equal(run.status, 0, output(run));
  assert.match(output(run), /__a {2}marked already/);
  assert.match(output(run), /To mark them: stack-plan mark p1$/m);
});
