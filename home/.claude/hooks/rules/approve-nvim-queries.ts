// Lets an agent ask the Neovim behind VS Code about its mappings, options and messages.
// --remote-expr runs any Vimscript, so only Ex commands that list or query are allowed.

import { homedir } from 'node:os';
import { join } from 'node:path';

import type { ConsumerRuleFile } from '../../../../.agent-harness/.claude/hooks/src/rule-kit';

/** The socket .config/nvim.kickstart/vscode-init.lua starts. */
const SOCKET = join(homedir(), '.local/state/nvim/vscode.sock');

// A map command with no rhs only lists, and `set opt?` only shows; `|`, quotes and backslashes could chain or escape.
const READ_ONLY_EX = [
  /^(verbose )?[nvxsoilct]?(nore)?map( [^\s"'\\|]+)?$/,
  /^(verbose )?set( [a-z]+\?)+$/,
  /^(messages|scriptnames|version)$/,
];

function isReadOnlyExpr(expr: string): boolean {
  const ex = /^execute\("([^"]*)"\)$/.exec(expr)?.[1];
  return ex !== undefined && READ_ONLY_EX.some((pattern) => pattern.test(ex));
}

function isNvimQuery(argv: readonly string[]): boolean {
  const [program, serverFlag, socket, exprFlag, expr, ...rest] = argv;
  return (
    program === 'nvim' &&
    serverFlag === '--server' &&
    socket === SOCKET &&
    exprFlag === '--remote-expr' &&
    expr !== undefined &&
    rest.length === 0 &&
    isReadOnlyExpr(expr)
  );
}

const rules: ConsumerRuleFile = (kit) => [
  {
    name: 'approve-nvim-queries',
    family: 'allow',
    judgesRedirects: true,
    run: ({ command, cwd }, { projectDir }) => {
      const argv = kit.literalCommandArgv(command);
      if (!argv || !isNvimQuery(argv) || kit.hasInputRedirect(command)) {
        return kit.PASS;
      }
      if (
        kit.hasFileWriteRedirect(command) &&
        !kit.redirectsOnlyIntoScratch(command, cwd, projectDir)
      ) {
        return kit.PASS;
      }

      return {
        kind: 'allow',
        reason: 'a read-only query to the VS Code Neovim',
      };
    },
  },
];

export default rules;
