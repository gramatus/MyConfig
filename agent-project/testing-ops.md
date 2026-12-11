# Running tests in MyConfig

Which npm script runs which suite here, how to narrow a run, and what each run costs. Run the scripts, never `node --test` or another runner directly.

## Suites

| Script | Runs | Cost |
| --- | --- | --- |
| `npm run test` | Every `scripts/*.test.mts` and every skill's `scripts/*.test.mts` | Several minutes. The stack-plan files alone take over two minutes. |
| `npm run test:hook-rules` | Every `home/.claude/hooks/rules/*.test.ts` | About half a minute per rule file. |
| `npm run test:path -- <files>` | Only the test files named | The way to run what a change needs. |

Every suite runs in throwaway git repositories under the system temp folder and needs nothing running first. Output goes to the terminal only, so send a long run to a file under `.agent-context/.tmp/` and read the summary at its end.

## Which files a change needs

- A change to one `stack-plan` command runs that command's `scripts/stack-plan.<command>.test.mts`.
- A change to a helper several commands share, such as the stack reading, the origin state or the replay, runs every `scripts/stack-plan*.test.mts`.
- A change to a hook rule runs the test file beside it.

`npm run test` is for the end of a larger change, or on request.
