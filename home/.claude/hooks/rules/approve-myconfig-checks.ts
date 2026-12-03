// Lets an agent working in another repository run this repository's checks.
// The harness's docs/hooks/guards.md → "Personal rules" says how this folder loads.

import type { ConsumerRuleFile } from '../../../../.agent-harness/.claude/hooks/src/rule-kit';

const MYCONFIG_ROOT = '/repos/MyConfig';

const CHECK_SCRIPTS = new Set([
  'check',
  'format',
  'format:check',
  'lint',
  'lint:fix',
  'test',
  'test:hook-rules',
  'typecheck',
  'typecheck:hook-rules',
  'typecheck:scripts',
  'typecheck:skills',
]);

const CHECK_SCRIPTS_TAKING_FILES = new Set([
  'format:path',
  'lint:path',
  'test:path',
]);

/** Returns whether npm, running in MyConfig, would read `path` as a file inside it. */
function isPlainMyConfigPath(path: string): boolean {
  if (!/^[\w./][\w./-]*$/.test(path) || path.split('/').includes('..')) {
    return false;
  }

  return !path.startsWith('/') || path.startsWith(`${MYCONFIG_ROOT}/`);
}

function isMyConfigCheck(argv: readonly string[]): boolean {
  const [program, prefixFlag, directory, verb, script, ...rest] = argv;
  if (program !== 'npm' || prefixFlag !== '--prefix' || verb !== 'run') {
    return false;
  }
  if (directory !== MYCONFIG_ROOT && directory !== `${MYCONFIG_ROOT}/`) {
    return false;
  }
  if (CHECK_SCRIPTS.has(script)) {
    return rest.length === 0;
  }

  const [separator, ...files] = rest;
  return (
    CHECK_SCRIPTS_TAKING_FILES.has(script) &&
    separator === '--' &&
    files.length > 0 &&
    files.every(isPlainMyConfigPath)
  );
}

const rules: ConsumerRuleFile = (kit) => [
  {
    name: 'approve-myconfig-checks',
    family: 'allow',
    judgesRedirects: true,
    run: ({ command, cwd }, { projectDir }) => {
      const argv = kit.literalCommandArgv(command);
      if (!argv || !isMyConfigCheck(argv) || kit.hasInputRedirect(command)) {
        return kit.PASS;
      }
      if (
        kit.hasFileWriteRedirect(command) &&
        !kit.redirectsOnlyIntoScratch(command, cwd, projectDir)
      ) {
        return kit.PASS;
      }

      return { kind: 'allow', reason: "one of MyConfig's own checks" };
    },
  },
];

export default rules;
