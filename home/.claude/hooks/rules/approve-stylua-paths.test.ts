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

describe('approve-stylua-paths - takes a stylua run - allows checking or formatting workspace files only', () => {
  for (const command of [
    'stylua --check .config/nvim.kickstart/vscode-init.lua',
    'stylua .config/nvim.kickstart/vscode-init.lua',
    'stylua --check .config/nvim.kickstart',
    'stylua --check init.lua lua/plugins > .agent-context/.tmp/stylua.txt 2>&1',
  ]) {
    test(`allows ${command}`, () => {
      const { allowed, reply } = askGuard(command);
      assert.ok(allowed, reply.stderr);
    });
  }

  for (const [reason, command] of [
    ['no path is given', 'stylua --check'],
    ['the path is absolute', 'stylua /etc/init.lua'],
    ['the path climbs out of the workspace', 'stylua ../other/init.lua'],
    ['the path is in the home folder', 'stylua ~/init.lua'],
    ['it reads stdin', 'stylua -'],
    [
      'another flag can point at any config',
      'stylua --config-path x.toml init.lua',
    ],
    ['--check comes after a path', 'stylua init.lua --check'],
    ['the output lands outside scratch', 'stylua --check init.lua > out.txt'],
  ]) {
    test(`leaves a command to the user if ${reason}: ${command}`, () => {
      assert.equal(askGuard(command).allowed, false);
    });
  }
});
