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
  otherRepo = mkdtempSync(join(tmpdir(), 'myconfig-hook-rules-'));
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

/** Asks twice in one session, because the first lint, format or test run only meets a teach. */
function isAllowed(command: string): boolean {
  return askGuard(command).allowed || askGuard(command).allowed;
}

describe('approve-myconfig-checks - takes a command run from another repository - allows only checks in MyConfig', () => {
  for (const command of [
    'npm --prefix /repos/MyConfig run check',
    'npm --prefix /repos/MyConfig run lint',
    'npm --prefix /repos/MyConfig run typecheck',
    'npm --prefix /repos/MyConfig run typecheck:hook-rules',
    'npm --prefix /repos/MyConfig run test:hook-rules',
    'npm --prefix /repos/MyConfig run format',
    'npm --prefix /repos/MyConfig run test 2>&1',
    'npm --prefix /repos/MyConfig run check > .agent-context/.tmp/check.txt 2>&1',
    'npm --prefix /repos/MyConfig run test:path -- scripts/stack-plan.test.mts',
    'npm --prefix /repos/MyConfig run format:path -- /repos/MyConfig/scripts/git-tools.mts',
  ]) {
    test(`allows ${command}`, () => {
      assert.ok(isAllowed(command), askGuard(command).reply.stderr);
    });
  }

  for (const [reason, command] of [
    ['it installs packages', 'npm --prefix /repos/MyConfig install'],
    ['the repository is another one', 'npm --prefix /repos/gnist-cli run test'],
    [
      'the file is outside MyConfig',
      'npm --prefix /repos/MyConfig run format:path -- /repos/gnist-cli/package.json',
    ],
    [
      'the path climbs out of MyConfig',
      'npm --prefix /repos/MyConfig run format:path -- ../gnist-cli/package.json',
    ],
    [
      'a flag could change what the tool does',
      'npm --prefix /repos/MyConfig run lint:path -- --config=other.mjs scripts',
    ],
    [
      'a whole-tree check takes no extra arguments',
      'npm --prefix /repos/MyConfig run format -- /repos/gnist-cli',
    ],
    [
      'the output lands outside scratch',
      'npm --prefix /repos/MyConfig run check > check.txt',
    ],
  ]) {
    test(`leaves a command to the user if ${reason}: ${command}`, () => {
      assert.equal(isAllowed(command), false);
    });
  }
});
