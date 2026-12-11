// Asks the harness's real guard, from a throwaway repository with no rules of its own.
// Run it with `npm run test:hook-rules`; it needs the .agent-harness/ checkout.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

const HARNESS_HOOKS = join(
  import.meta.dirname,
  '../../../../.agent-harness/.claude/hooks',
);

let otherRepo: string;

before(() => {
  otherRepo = mkdtempSync(join(tmpdir(), 'stack-plan-hook-rules-'));
  const hooksDir = join(otherRepo, '.claude', 'hooks');
  mkdirSync(hooksDir, { recursive: true });
  // Linked one by one, so the guard's log, state and build cache stay in the fixture.
  for (const entry of ['dist', 'src', 'deny-ask-user.shared.json']) {
    symlinkSync(join(HARNESS_HOOKS, entry), join(hooksDir, entry));
  }
});

after(() => {
  rmSync(otherRepo, { recursive: true, force: true });
});

function askGuard(command: string) {
  const reply = spawnSync(
    'node',
    [join(otherRepo, '.claude/hooks/dist/run.mjs')],
    {
      cwd: otherRepo,
      encoding: 'utf8',
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: otherRepo,
        AGENT_HOOKS_USER_RULES: import.meta.dirname,
      },
      input: JSON.stringify({
        hook_event_name: 'PreToolUse',
        session_id: command,
        cwd: otherRepo,
        tool_name: 'Bash',
        tool_input: { command },
      }),
    },
  );

  return {
    allowed: reply.stdout.includes('"permissionDecision":"allow"'),
    reply,
  };
}

describe('approve-stack-plan-checks - takes a stack-plan command - allows only the forms that write nothing', () => {
  for (const command of [
    'stack-plan todo',
    'stack-plan mode',
    'stack-plan push-commands',
    'stack-plan pc',
    'stack-plan recover',
    'stack-plan save -n',
    'stack-plan s --dry-run',
    'stack-plan preview -n',
    'stack-plan p -n',
    'stack-plan verify -n',
    'stack-plan v -n --verbose',
    'stack-plan restore -n',
    'stack-plan restore -n 261209-1249',
    'stack-plan mark -n feat/a fix/b',
    'stack-plan unmark -n __feat/a',
    'stack-plan snapshot --list',
    'stack-plan needs feat/a',
    'stack-plan cut feat/a',
    'stack-plan cut __feat/a __fix/b',
    'stack-plan extract',
    'stack-plan extract --rebase',
    'stack-plan x',
    'stack-plan extract --from-copy __fix/actionlint-findings',
    'stack-plan sync --no-fetch',
    'stack-plan extract -b origin/develop',
    'stack-plan extract --base origin/main --verbose',
    'stack-plan extract > .agent-context/.tmp/extract-check.txt 2>&1',
  ]) {
    test(`allows ${command}`, () => {
      assert.ok(askGuard(command).allowed, askGuard(command).reply.stderr);
    });
  }

  for (const [reason, command] of [
    ['export writes the plan file', 'stack-plan export'],
    ['save without -n writes notes', 'stack-plan save'],
    ['preview without -n saves first', 'stack-plan preview'],
    ['p without -n saves first', 'stack-plan p'],
    ['verify without -n clears records', 'stack-plan verify'],
    ['apply rebases', 'stack-plan apply'],
    ['continue rebases', 'stack-plan continue'],
    ['prepare writes the plan file', 'stack-plan prepare'],
    ['--apply moves branches', 'stack-plan extract --apply'],
    ['x --apply moves branches', 'stack-plan x --apply'],
    ['-f overrides a finding', 'stack-plan cut feat/a -f'],
    ['--merged calls gh and fetches', 'stack-plan cut --merged'],
    ['sync fetches and prunes', 'stack-plan sync'],
    ['sync --apply rebases', 'stack-plan sync --no-fetch --apply'],
    ['extractable writes blocked reasons', 'stack-plan extractable'],
    ['--upto sets waiting flags', 'stack-plan extractable --upto feat/a'],
    ['mode full sets config', 'stack-plan mode full'],
    ['snapshot records refs', 'stack-plan snapshot'],
    ['restore moves branches', 'stack-plan restore'],
    [
      'restore --origin fetches and moves branches',
      'stack-plan restore --origin',
    ],
    ['backup pushes to origin', 'stack-plan backup'],
    ['needs with others records them', 'stack-plan needs feat/a fix/b'],
    ['--clear forgets needs', 'stack-plan needs feat/a --clear'],
    ['mark without -n renames', 'stack-plan mark feat/a'],
    ['recover --apply creates branches', 'stack-plan recover --apply'],
    ['generate-commands writes a file', 'stack-plan generate-commands'],
    ['gc writes a file', 'stack-plan gc'],
    ['a base that is not a plain ref', 'stack-plan extract -b main..HEAD'],
    ['the output lands outside scratch', 'stack-plan extract > check.txt'],
    ['another program', 'stack-planner todo'],
  ]) {
    test(`leaves a command to the user if ${reason}: ${command}`, () => {
      assert.equal(askGuard(command).allowed, false);
    });
  }
});
