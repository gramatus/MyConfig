// Lets an agent run the forms of stack-plan that check or show and write nothing.
// docs/stack-plan.md describes each command; the forms left out write notes, config, refs or the plan file.

import type { ConsumerRuleFile } from '../../../../.agent-harness/.claude/hooks/src/rule-kit';

const DRY_RUN = new Set(['-n', '--dry-run']);
const VERB_ALIASES: Record<string, string> = {
  s: 'save',
  p: 'preview',
  v: 'verify',
  x: 'extract',
  pc: 'push-commands',
};

/** Returns whether git would read `name` as a plain branch, ref or snapshot stamp, never as a flag or a range. */
function isPlainName(name: string | undefined): name is string {
  return (
    name !== undefined && /^\w[\w./-]*$/.test(name) && !name.includes('..')
  );
}

/** Drops `--verbose` and every `-b`/`--base <ref>`, or returns undefined where a base is not a plain ref. */
function withoutSharedFlags(words: readonly string[]): string[] | undefined {
  const kept: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (words[i] === '--verbose') continue;
    if (words[i] === '-b' || words[i] === '--base') {
      if (!isPlainName(words[++i])) return undefined;
      continue;
    }
    kept.push(words[i]);
  }

  return kept;
}

const isDryRunOnly = (rest: readonly string[]) =>
  rest.length === 1 && DRY_RUN.has(rest[0]);

function isReadOnlyForm(verb: string, rest: string[]): boolean {
  const names = rest.filter((word) => !word.startsWith('-'));
  const flags = rest.filter((word) => word.startsWith('-'));
  if (!names.every(isPlainName)) return false;

  switch (verb) {
    case 'todo':
    case 'mode':
    case 'push-commands':
    case 'recover':
      return rest.length === 0;
    case 'save':
    case 'preview':
    case 'verify':
      return isDryRunOnly(rest);
    case 'restore':
      return flags.length === 1 && DRY_RUN.has(flags[0]) && names.length <= 1;
    case 'mark':
    case 'unmark':
      return flags.length === 1 && DRY_RUN.has(flags[0]) && names.length > 0;
    case 'snapshot':
      return rest.length === 1 && rest[0] === '--list';
    case 'needs':
      return rest.length === 1 && names.length === 1;
    case 'cut':
      return flags.length === 0 && names.length > 0;
    case 'extract':
      return flags.every(
        (flag) => flag === '--rebase' || flag === '--from-copy',
      );
    case 'sync':
      return rest.length === 1 && rest[0] === '--no-fetch';
    default:
      return false;
  }
}

function isStackPlanCheck(argv: readonly string[]): boolean {
  const [program, given, ...words] = argv;
  if (program !== 'stack-plan' || given === undefined) return false;
  const rest = withoutSharedFlags(words);

  return (
    rest !== undefined && isReadOnlyForm(VERB_ALIASES[given] ?? given, rest)
  );
}

const rules: ConsumerRuleFile = (kit) => [
  {
    name: 'approve-stack-plan-checks',
    family: 'allow',
    judgesRedirects: true,
    run: ({ command, cwd }, { projectDir }) => {
      const argv = kit.literalCommandArgv(command);
      if (!argv || !isStackPlanCheck(argv) || kit.hasInputRedirect(command)) {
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
        reason: 'a stack-plan form that only checks or shows',
      };
    },
  },
];

export default rules;
