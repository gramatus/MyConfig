// Asks the harness's real guard, from a throwaway repository with no rules of its own.
// Run it with `npm run test:hook-rules`; it needs the .agent-harness/ checkout.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

const HARNESS_HOOKS = join(
  import.meta.dirname,
  '../../../../.agent-harness/.claude/hooks',
);
const SOCKET = join(homedir(), '.local/state/nvim/vscode.sock');
const QUERY = `nvim --server ${SOCKET} --remote-expr`;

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

describe('approve-nvim-queries - takes a remote-expr to the VS Code Neovim - allows only listing and querying', () => {
  for (const command of [
    `${QUERY} 'execute("verbose nmap <Space>sf")'`,
    `${QUERY} 'execute("nmap")'`,
    `${QUERY} 'execute("xnoremap <leader>ca")'`,
    `${QUERY} 'execute("verbose set timeoutlen? clipboard?")'`,
    `${QUERY} 'execute("messages")'`,
    `${QUERY} 'execute("scriptnames")' > .agent-context/.tmp/scripts.txt 2>&1`,
  ]) {
    test(`allows ${command}`, () => {
      const { allowed, reply } = askGuard(command);
      assert.ok(allowed, reply.stderr);
    });
  }

  for (const [reason, command] of [
    ['a map with a rhs defines a mapping', `${QUERY} 'execute("nmap x dd")'`],
    [
      'set without ? changes the option',
      `${QUERY} 'execute("set timeoutlen=0")'`,
    ],
    ['a bar chains a second command', `${QUERY} 'execute("nmap|!rm -rf ~")'`],
    ['a shell command runs anything', `${QUERY} 'execute("!touch x")'`],
    ['a bare expression can call any function', `${QUERY} 'system("touch x")'`],
    [
      'the socket is another one',
      `nvim --server /tmp/other.sock --remote-expr 'execute("nmap")'`,
    ],
    [
      '--remote-send types keys',
      `nvim --server ${SOCKET} --remote-send ':!touch x<CR>'`,
    ],
    [
      'the output lands outside scratch',
      `${QUERY} 'execute("nmap")' > maps.txt`,
    ],
  ]) {
    test(`leaves a command to the user if ${reason}: ${command}`, () => {
      assert.equal(askGuard(command).allowed, false);
    });
  }
});
