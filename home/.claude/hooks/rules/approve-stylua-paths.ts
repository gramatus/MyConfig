// Lets an agent check or format Lua files in the workspace with stylua.
// Only `stylua [--check] <relative paths>`; other flags, such as --config-path or --glob, stay with the user.

import type { ConsumerRuleFile } from '../../../../.agent-harness/.claude/hooks/src/rule-kit';

function isWorkspacePath(word: string): boolean {
  return (
    word !== '' &&
    !word.startsWith('-') &&
    !word.startsWith('/') &&
    !word.startsWith('~') &&
    !word.split('/').includes('..')
  );
}

function isStyluaOnPaths(argv: readonly string[]): boolean {
  const [program, ...rest] = argv;
  const paths = rest[0] === '--check' ? rest.slice(1) : rest;
  return (
    program === 'stylua' && paths.length > 0 && paths.every(isWorkspacePath)
  );
}

const rules: ConsumerRuleFile = (kit) => [
  {
    name: 'approve-stylua-paths',
    family: 'allow',
    judgesRedirects: true,
    run: ({ command, cwd }, { projectDir }) => {
      const argv = kit.literalCommandArgv(command);
      if (!argv || !isStyluaOnPaths(argv) || kit.hasInputRedirect(command)) {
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
        reason: 'stylua on files inside the workspace',
      };
    },
  },
];

export default rules;
