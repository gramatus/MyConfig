import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';

import {
  addToLayer,
  buildStack,
  editPlan,
  isPickOf,
  makeRepo,
  pickAbove,
  placeAbove,
  planPath,
  type Repo,
  type Run,
} from './stack-plan.fixture.mts';

const output = (run: Run) => `${run.stdout}\n${run.stderr}`;
const tip = (repo: Repo, ref: string) => repo.git('rev-parse', ref).trim();
const noteOn = (repo: Repo, sha: string) => {
  try {
    return repo.git('notes', '--ref=refs/notes/target', 'show', sha).trim();
  } catch {
    return '';
  }
};
const stopOn = (repo: Repo, sha: string) => {
  try {
    return repo
      .git('notes', '--ref=refs/notes/stackplan-stop', 'show', sha)
      .trim();
  } catch {
    return '';
  }
};
const rankOn = (repo: Repo, sha: string) => {
  try {
    return repo
      .git('notes', '--ref=refs/notes/stackplan-tip', 'show', sha)
      .trim();
  } catch {
    return '';
  }
};
const isMarker = (line: string) => line.startsWith('# ---- untagged');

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

const saved = (repo: Repo, ...flags: string[]) => {
  const run = repo.stackPlan('save', '-b', 'main', ...flags);
  assert.equal(run.status, 0, output(run));
  return run;
};

/** Places `waiting` above p2, applies `edit` on top, and checks save refuses the file with `problem` and writes no note. */
const refused = (
  repo: Repo,
  waiting: string,
  edit: (lines: string[]) => string[],
  problem: RegExp,
) => {
  editPlan(repo, (lines) => edit(pickAbove(waiting, 'p2')(lines)));

  const run = repo.stackPlan('save', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(output(run), /no notes written/);
  assert.match(output(run), problem);
  assert.equal(noteOn(repo, waiting), '');
};

const insertAbove =
  (line: string, target: (line: string) => boolean) => (lines: string[]) => {
    const at = lines.findIndex(target);
    return [...lines.slice(0, at), line, ...lines.slice(at)];
  };

test('save writes a note naming the branch a waiting commit is placed above', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));

  const run = saved(repo);

  assert.equal(noteOn(repo, waiting), 'p1');
  assert.match(output(run), /1 notes changed/);
});

test('save -n lists the note under its branch and writes none', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));

  const run = saved(repo, '-n');

  assert.match(
    output(run),
    new RegExp(`^p1\\n {2}${waiting.slice(0, 10)} {2}more one$`, 'm'),
  );
  assert.match(output(run), /1 notes would change/);
  assert.equal(noteOn(repo, waiting), '');
});

test('save removes the note from a placed commit moved back below the untagged marker', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));
  saved(repo);
  editPlan(repo, (lines) => {
    const pick = lines.find(isPickOf(waiting))!;
    return [...lines.filter((line) => line !== pick), pick];
  });

  const run = saved(repo);

  assert.equal(noteOn(repo, waiting), '');
  assert.match(output(run), /untag/);
});

test('save leaves a commit made after export untagged, names it, and moves exported-at to the new tip', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));
  const later = repo.commit('later', { 'later.txt': 'later\n' });

  const run = saved(repo);

  assert.equal(noteOn(repo, waiting), 'p1');
  assert.equal(noteOn(repo, later), '');
  assert.match(output(run), /left untagged, committed after export:\n.*later/);
  assert.match(
    readFileSync(planPath(repo), 'utf8'),
    new RegExp(`^# exported-at: ${later}$`, 'm'),
  );
});

test('save refuses a plan exported before wip was rewritten, and names export as the remedy', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, pickAbove(waiting, 'p1'));
  repo.git('commit', '-q', '--amend', '-m', 'more one, reworded');

  const run = repo.stackPlan('save', '-b', 'main');

  assert.equal(run.status, 1, output(run));
  assert.match(
    output(run),
    /wip was rewritten since export \(was \w+\); export again/,
  );
});

test('save refuses a plan whose update-ref line for a stack branch is gone, and writes no note for the placements in it', (t) => {
  const { repo, waiting } = waitingCommit(t);
  refused(
    repo,
    waiting,
    (lines) => lines.filter((line) => line !== 'update-ref refs/heads/p1'),
    /update-ref p1 is missing; every stack branch keeps its line/,
  );
});

test('save refuses a plan listing a stack branch twice', (t) => {
  const { repo, waiting } = waitingCommit(t);
  refused(
    repo,
    waiting,
    insertAbove('update-ref refs/heads/p1', isMarker),
    /update-ref p1 is listed twice/,
  );
});

test('save refuses a new empty branch at the bottom of the stack, because git cannot tell it from the base', (t) => {
  const { repo, waiting } = waitingCommit(t);
  refused(
    repo,
    waiting,
    (lines) =>
      placeAbove(
        lines,
        'update-ref refs/heads/p0',
        (line) => line === 'update-ref refs/heads/p1',
      ),
    /p0 is new and empty at the bottom of the stack/,
  );
});

test('save refuses a stop below the untagged marker', (t) => {
  const { repo, waiting } = waitingCommit(t);
  refused(
    repo,
    waiting,
    (lines) => [...lines, 'stop run yarn install'],
    /stop below the untagged marker/,
  );
});

test('save refuses a stop with no message', (t) => {
  const { repo, waiting } = waitingCommit(t);
  refused(
    repo,
    waiting,
    insertAbove('stop', (line) => line === 'update-ref refs/heads/p1'),
    /stop needs a message/,
  );
});

test('save stores a stop after a commit that stays in its branch, export writes it back by SHA, and deleting that line removes it', (t) => {
  const { repo } = waitingCommit(t);
  const one = tip(repo, 'p1');
  const line = `stop after ${one.slice(0, 10)} amend it`;
  editPlan(repo, insertAbove(line, isMarker));
  saved(repo);
  assert.equal(stopOn(repo, one), 'amend it');
  editPlan(repo, (lines) => {
    assert.ok(lines.includes(`>>> [break] ${line}`), lines.join('\n'));
    return lines.filter((candidate) => !candidate.includes('stop after'));
  });

  const run = saved(repo);

  assert.equal(stopOn(repo, one), '');
  assert.match(output(run), /unstop {2}after/);
});

test('save refuses a stop after a commit outside the stack', (t) => {
  const { repo, waiting } = waitingCommit(t);
  const onMain = tip(repo, 'main');
  refused(
    repo,
    waiting,
    insertAbove(`stop after ${onMain.slice(0, 10)} amend it`, isMarker),
    /is not in main\.\.wip; export again/,
  );
});

test('save ranks a commit listed above its own branch, export lists it there as >>> [tip], and a pick already at the tip gets no rank', (t) => {
  const repo = makeRepo(t);
  buildStack(repo, [
    { branch: 'p1', subject: 'add one', files: { 'one.txt': 'one\n' } },
    { branch: 'p2', subject: 'add two', files: { 'two.txt': 'two\n' } },
  ]);
  const one = tip(repo, 'p1');
  addToLayer(repo, 'p1', ['p2'], 'add three', { 'three.txt': 'three\n' });
  const three = tip(repo, 'p1');
  editPlan(repo, pickAbove(three, 'p1'));
  saved(repo);
  assert.equal(rankOn(repo, three), '');
  editPlan(repo, pickAbove(one, 'p1'));

  saved(repo);

  assert.equal(rankOn(repo, one), '1');
  editPlan(repo, (lines) => {
    const at = lines.indexOf('update-ref refs/heads/p1');
    assert.match(
      lines[at - 1],
      new RegExp(`^pick ${one.slice(0, 10)} >>> \\[tip\\] add one$`),
    );
    return lines;
  });
});

test('save refuses to adopt a commit main already holds', (t) => {
  const { repo, waiting } = waitingCommit(t);
  const onMain = tip(repo, 'main');
  refused(
    repo,
    waiting,
    pickAbove(onMain, 'p1'),
    /cannot be adopted: it is already in main/,
  );
});

test('save refuses to adopt an outside commit that makes the same change as a stack commit', (t) => {
  const { repo, waiting } = waitingCommit(t);
  repo.git('checkout', '-q', '--detach', 'main');
  const twin = repo.commit('add one elsewhere', { 'one.txt': 'one\n' });
  repo.git('checkout', '-q', 'wip');
  refused(
    repo,
    waiting,
    pickAbove(twin, 'p1'),
    new RegExp(
      `cannot be adopted: it makes the same change as ${tip(repo, 'p1').slice(0, 10)} in the stack`,
    ),
  );
});

test('save refuses fixup in short mode, because only full mode folds by the plan', (t) => {
  const { repo, waiting } = waitingCommit(t);
  const notes = tip(repo, 'wip~1');
  refused(
    repo,
    waiting,
    (lines) =>
      lines.map((line) =>
        isPickOf(notes)(line) ? line.replace(/^pick/, 'fixup') : line,
      ),
    /fixup needs full mode/,
  );
});

const isUnfinishedMarker = (line: string) =>
  line.startsWith('# ---- unfinished');
const unfinishedFlag = (repo: Repo, branch: string) => {
  try {
    return repo
      .git('config', '--get', `branch.${branch}.stackUnfinished`)
      .trim();
  } catch {
    return '';
  }
};
const moveUnfinishedMarker =
  (target: (line: string) => boolean) => (lines: string[]) =>
    placeAbove(lines, lines.find(isUnfinishedMarker)!, target);

test('save flags the branches below the unfinished marker, and clears the flags when the marker moves back up past them', (t) => {
  const { repo } = waitingCommit(t);
  editPlan(
    repo,
    moveUnfinishedMarker((line) => line === 'update-ref refs/heads/p2'),
  );

  const run = saved(repo);

  assert.equal(unfinishedFlag(repo, 'p2'), 'true');
  assert.equal(unfinishedFlag(repo, 'p1'), '');
  assert.match(output(run), /1 unfinished flag changed/);

  editPlan(repo, moveUnfinishedMarker(isMarker));
  saved(repo);

  assert.equal(unfinishedFlag(repo, 'p2'), '');
});

test('save -n lists an unfinished flag and sets none', (t) => {
  const { repo } = waitingCommit(t);
  editPlan(
    repo,
    moveUnfinishedMarker((line) => line === 'update-ref refs/heads/p2'),
  );

  const run = saved(repo, '-n');

  assert.match(output(run), /^unfinished {2}p2$/m);
  assert.equal(unfinishedFlag(repo, 'p2'), '');
});

test('save refuses the unfinished marker below the untagged marker', (t) => {
  const { repo, waiting } = waitingCommit(t);
  refused(
    repo,
    waiting,
    (lines) => [
      ...lines.filter((line) => !isUnfinishedMarker(line)),
      lines.find(isUnfinishedMarker)!,
    ],
    /unfinished marker below the untagged marker/,
  );
});

test('save warns that a new branch below the unfinished marker counts as unfinished', (t) => {
  const { repo, waiting } = waitingCommit(t);
  editPlan(repo, (lines) => {
    const moved = moveUnfinishedMarker(
      (line) => line === 'update-ref refs/heads/p2',
    )(lines);
    const at = moved.indexOf('update-ref refs/heads/p2');
    return pickAbove(
      waiting,
      'p3',
    )([
      ...moved.slice(0, at + 1),
      'update-ref refs/heads/p3',
      ...moved.slice(at + 1),
    ]);
  });

  const run = saved(repo);

  assert.equal(unfinishedFlag(repo, 'p3'), 'true');
  assert.match(
    output(run),
    /p3 is new and sits below the unfinished marker, so it counts as unfinished/,
  );
});

const isWaitingMarker = (line: string) => line.startsWith('# ---- waiting');
const branchConfig = (repo: Repo, branch: string, key: string) => {
  try {
    return repo.git('config', '--get', `branch.${branch}.${key}`).trim();
  } catch {
    return '';
  }
};
const moveWaitingMarker =
  (target: (line: string) => boolean) => (lines: string[]) =>
    placeAbove(lines, lines.find(isWaitingMarker)!, target);

test('save flags the branches above the waiting marker, and clears the flag and the reason when the marker moves back down past them', (t) => {
  const { repo } = waitingCommit(t);
  editPlan(
    repo,
    moveWaitingMarker((line) => line === 'update-ref refs/heads/p2'),
  );

  const run = saved(repo);

  assert.equal(branchConfig(repo, 'p1', 'stackWaiting'), 'true');
  assert.equal(branchConfig(repo, 'p2', 'stackWaiting'), '');
  assert.match(output(run), /1 waiting flag changed/);

  repo.git('config', 'branch.p1.stackBlocked', 'conflicts (as of 2026-12-07)');
  editPlan(
    repo,
    moveWaitingMarker((line) => line === 'update-ref refs/heads/p1'),
  );
  saved(repo);

  assert.equal(branchConfig(repo, 'p1', 'stackWaiting'), '');
  assert.equal(branchConfig(repo, 'p1', 'stackBlocked'), '');
});

test("save keeps a wait note above an update-ref as that branch's, and forgets it once the line is gone", (t) => {
  const { repo } = waitingCommit(t);
  editPlan(repo, (lines) =>
    placeAbove(
      lines,
      'wait the review of #12',
      (line) => line === 'update-ref refs/heads/p1',
    ),
  );

  saved(repo);

  assert.equal(branchConfig(repo, 'p1', 'stackWaitFor'), 'the review of #12');

  editPlan(repo, (lines) => lines.filter((line) => !line.startsWith('wait ')));
  saved(repo);

  assert.equal(branchConfig(repo, 'p1', 'stackWaitFor'), '');
});

const accepted = (repo: Repo, branch: string) => {
  try {
    return repo
      .git('config', '--get-all', `branch.${branch}.stackAccepted`)
      .split('\n')
      .filter(Boolean);
  } catch {
    return [];
  }
};
const isP1 = (line: string) => line === 'update-ref refs/heads/p1';

test("save keeps the accept lines above an update-ref, next to a wait, as that branch's accepted findings, and forgets them once the lines are gone", (t) => {
  const { repo } = waitingCommit(t);
  editPlan(repo, (lines) =>
    placeAbove(
      placeAbove(
        placeAbove(lines, 'accept cohesion: two topics on purpose', isP1),
        'wait the review of #12',
        isP1,
      ),
      'accept standing-alone: describes a later policy',
      isP1,
    ),
  );

  const run = saved(repo);

  assert.deepEqual(accepted(repo, 'p1'), [
    'cohesion: two topics on purpose',
    'standing-alone: describes a later policy',
  ]);
  assert.equal(branchConfig(repo, 'p1', 'stackWaitFor'), 'the review of #12');
  assert.match(output(run), /1 accepted finding list changed/);

  editPlan(repo, (lines) =>
    lines.filter((line) => !line.startsWith('accept ')),
  );
  saved(repo);

  assert.deepEqual(accepted(repo, 'p1'), []);
});

test('save refuses an accept that no update-ref follows', (t) => {
  const { repo, waiting } = waitingCommit(t);
  refused(
    repo,
    waiting,
    (lines) => placeAbove(lines, 'accept cohesion: on purpose', isMarker),
    /an accept goes right above an update-ref/,
  );
});

test('save refuses an accept with no finding', (t) => {
  const { repo, waiting } = waitingCommit(t);
  refused(
    repo,
    waiting,
    (lines) => placeAbove(lines, 'accept', isP1),
    /accept needs the finding/,
  );
});

test('save refuses a wait that no update-ref follows', (t) => {
  const { repo, waiting } = waitingCommit(t);
  refused(
    repo,
    waiting,
    (lines) => placeAbove(lines, 'wait the review of #12', isMarker),
    /a wait goes right above an update-ref/,
  );
});

test('save refuses the waiting marker below the unfinished marker', (t) => {
  const { repo, waiting } = waitingCommit(t);
  refused(
    repo,
    waiting,
    (lines) => placeAbove(lines, lines.find(isWaitingMarker)!, isMarker),
    /waiting marker below the unfinished marker/,
  );
});
