---
name: rebase-resolve
description: Run a stack-plan rebase that moves commits to a verified finish, resolving every conflict on the way, and carry out the splits and moves a restack brief asks for. Typed only, because typing it approves the git operations its scripts perform.
disable-model-invocation: true
---

# Rebase resolve

ARGUMENTS: $ARGUMENTS

When the `ARGUMENTS:` line is not expanded, use the user's invocation text. Any arguments are extra flags for `stack-plan apply`, such as `-b <ref>`.

Take a stack-plan reorder from preview to a verified result without handing git steps back to the user. `/repos/MyConfig/docs/stack-plan.md` is the tool's guide: read it before the first step if this session has not.

**Name every commit by its subject, or a recognisable part of it, in anything the user reads.** A sha may follow as a second handle, never stand alone, because the user does not keep shas in their head. This binds the asks above all, which the user must be able to answer without looking anything up.

## Where you come in

**Check `git status` and look for a restack brief** at `.agent-context/active-work-context/restack-brief.md`. A brief whose last line starts `Done:` is finished, so treat it as absent.

1. **A rebase in progress** is the usual case. The user's own `sp preview` showed a few minor conflicts, they ran `sp apply -f`, and they typed this command at the first stop. Skip "Before the rebase starts" and begin at "At each stop". The user has read the preview and chosen the placements, and they started the rebase, so whether other sessions are idle is already settled. The feasibility check that step 7 of "At each stop" points back to still applies.
2. **No rebase and a live brief:** run "Carrying out a brief", then the rest of the skill from "Before the rebase starts".
3. **No rebase and no brief:** run the whole skill from "Before the rebase starts".

## What typing this command approves

**The user typing `/rebase-resolve` approves the git operations `scripts/rebase.mts` performs, and nothing else.** This is a declared exception to two rules that otherwise bind you: the system prompt's "commit or push only when the user asks", and a harness guide's "a blocked operation is never wrapped". The exception covers this script and this run, so:

- Run the script as `node <this skill's base directory>/scripts/rebase.mts <subcommand>`, with the absolute path printed when this skill loaded. A `~` or `$HOME` in the command trips other shell rules.
- Run `stack-plan` through the script, never directly. A harness may refuse the bare command.
- **Run any git command a stop needs through `rebase.mts git <args…>`**, never bare. It runs only during a rebase that the newest snapshot can undo, and it refuses the commands the table lists. Where it refuses one you need, stop and report, leaving the rebase where it is.
- `abort` and `stack-plan restore` stay the user's. Report the command, per "When something goes wrong", and never run either yourself.
- Edit stackplan.txt only when the user asks, or a live brief calls for it, before `start`. It is a file edit, not a git operation, so this exception is not what allows it.

| Subcommand | Does |
| --- | --- |
| `export` | `stack-plan export`, which keeps the earlier plan as `stackplan.txt.bak` |
| `mode [full\|short]` | `stack-plan mode`: shows the plan's mode, or switches it |
| `preview [flags]` | `stack-plan preview`, passing the flags through |
| `start [flags]` | `stack-plan apply -f`, accepting the todo without an editor, then `status` at the first stop. It prints the snapshot's stamp first |
| `status` | The pre-rebase tip, the commit being picked, whose stop a plan stop is, the next command, and each unmerged path |
| `continue [paths…] [--message-file <file>]` | Refuses while any marker remains or other unstaged changes exist. Stages the unmerged paths and the named ones, commits with the message file when given, continues, then shows the next stop or runs `stack-plan verify` |
| `abort` | `git rebase --abort`. Only when the user says so |
| `verify [flags]` | `stack-plan verify` |
| `compare <stamp>` | `stack-plan restore -n <stamp>`: each branch that moved since that snapshot, and the stat of how wip's tree differs from it. Changes nothing |
| `git <args…>` | Runs any git command, only during a rebase whose starting point the newest snapshot holds. Refuses `push`, `pull`, `gc`, `reflog expire`, `notes prune`, `rebase --abort`, deleting a branch the snapshot recorded, touching the snapshot refs, a global option before the command and a git alias |

Paths are relative to the repository root.

**Note the stamp the first `start` prints.** Where the user started the rebase, it is the newest file name in `.agent-context/active-work-context/snapshots/`, without `.json`. It is the state the whole run answers to, and the end check compares against it. A two-rebase move takes a second snapshot, so the newest one would hide whatever the first rebase broke.

## The restack brief

`/stack-review` and `/stack-extract` write a brief when they propose splits or moves, and ask the user to type this command. One entry per commit:

```markdown
## split: feat(vending): add the vending-react plugin

- part: `plugins/vending-react/**` — feat(vending): add the vending-react plugin
- part: `package.json` {hunks="@@ -12,6 +12,7 @@"}, `yarn.lock` — chore(vending): add the plugin's dependencies

## move: fix(hooks): quote the path in the guard

- part: `.claude/hooks/src/guard.ts` {hunks="@@ -40,7 +40,7 @@"} — fix(hooks): quote the path in the guard
- part: `.claude/hooks/src/guard.test.ts` — test(hooks): cover a path with spaces
- to: feat/hooks-part1
```

- **The heading names the commit by its current subject**, after `split:` or `move:`.
- **Each `part:` line lists files, or hunks as `{hunks="…"}` copied from `git show`, then its commit message after the dash.** A split lists every part, and the parts together hold the whole commit. A move whose part is the whole commit needs no split. A move of part of a commit lists every part too: its first part moves, and the rest stay where the commit is.
- **`to:` names the branch a move goes to.** A branch not yet in the stack is new: it is added directly above the PR branches and the `__` block, where it moves no branch under review.

When the run is over, append `Done: <date>, <the header line of your report>` as the brief's last line. Do not delete the file: the next brief overwrites it.

## Carrying out a brief

1. **Check each entry against the stack** before touching anything: the commit exists under that subject, and the parts cover it with no hunk left over or listed twice. Where an entry does not fit, stop and report it.
2. **Where an entry's commit already sits in a stack branch, switch the plan to full mode first.** A short-mode export lists only the commits waiting on wip, so such a commit has no `pick` line for its stop or move. Note what `mode` prints, then run `mode full` and `export`. In full mode, `preview` and `start` take the todo from the file, so keep every other line where export put it.
3. **A move of a whole commit is a placement**: move its `pick` line under the `to:` branch, as the guide's step 2 describes. Where the `to:` branch is new, add its `update-ref refs/heads/<name>` line where the format above places it, with the pick above it.
4. **For each split, and each move of part of a commit, add a stop line right below the commit's pick**, with a message that starts `restack:` and names the entry: `stop restack: split feat(vending): add the vending-react plugin`.
5. Run "Before the rebase starts", then `start`. At each `restack:` stop, follow "At a restack stop".
6. **A move of part of a commit takes a second rebase**, because the part does not exist as a commit until the first rebase has split it out. Once the first rebase verifies, run `export`, move the part's `pick` line under the `to:` branch, adding that branch's `update-ref` line where it is new, and run `preview` and `start` again. In full mode, moving the line also places the part within its new branch, so put it at the end unless the entry says otherwise.
7. Run "After the rebase" once the last rebase has verified. Where step 2 switched the mode, run `mode` with the mode it noted, so the user's plan is as they left it.

## Before the rebase starts

1. Run `preview`.
2. **Check that every moved commit landed on the branch it belongs to, conflict or not.** The user often moves many commits across many branches in one plan, and a commit placed on the wrong branch usually applies cleanly, so no conflict reveals it. [commit-placement.md](../../guides/commit-placement.md) says how to read each branch's commits and which signs to look for. Apply it to each moved commit at the branch the preview gives it.
3. For each conflict the preview predicts, read the moving commit's diff of the conflicting file with `git show <sha> -- <file>`. Grep the branch the commit will sit on for every symbol that diff relies on.
4. Decide whether the move is feasible. A commit moved below the commits it was written on top of is the usual cause, and it is feasible when the symbols it needs exist at its new position. Where it would need rewriting beyond conflict resolution, stop and say so. Name the preview's "to keep the old order" line as the fallback.
5. **Where a moved commit lands below a commit on the same topic that created the code it edits, the concept may have moved only in part.** The step 6 message asks whether to move that commit as well, ahead of the fallback.
6. Send one message, then wait. It names each suspect placement from step 2: the commit, where it lands, where it probably belongs and why. It asks whether other sessions on this repository are idle. They share one HEAD, so a commit made mid-rebase lands wherever the rebase has got to. **Where this session has been working on something else, suggest in the same message running the rebase in a fresh session**, and go on in this one if they say so.

Where the plan changes, usually by the user's own edit of stackplan.txt, run `preview` again and repeat steps 2 to 5, stopping again only for something the new preview raises. From `start` onwards, run through without asking.

## At each stop

**A stop from the plan shows in `status` as one of three lines, sorted by how its message starts.**

- **`restack stop:`**, a message starting `restack:`, is yours: follow "At a restack stop".
- **`agent stop:`**, a message starting `agent:`, is yours: follow "At an agent stop".
- **`user stop:`**, any other message, stops the run for the user, not for a conflict. Report the message with the stop's place, and never run `continue` past it. The user does the work it names, then runs `stack-plan continue` themselves.

1. Read `status`. The commit being picked decides what the resolution must hold.
2. **Resolve so the file holds that commit's change applied to the code at this position.** At a lower position, keep the older shapes the commit was written against, such as a function's earlier signature. The later commits bring their own parts back when they replay. Where a later commit's replay conflicts with lines you added, keep both changes.
3. **Copy any line you bring in exactly as the pre-rebase tip has it**, so later picks merge cleanly. `git grep -n <symbol> <pre-rebase tip> -- <file>` shows the spelling.
4. **Check what git did not flag.** Run the repository's typecheck. An import or symbol the commit used may come from a commit that now lands later, in a file git merged cleanly.
5. **Separate older breakage from yours.** For each typecheck error in a file this stop did not touch, check the same symbol at the original commit with `git grep -n <symbol> <original sha> -- <path>`. An error the original commit already had is a finding to report, never a fix to make here.
6. Run `git diff <pre-rebase tip> -- <file>`. It should differ only by commits still to replay.
7. **Where `status` marks a path modify/delete, its missing markers do not mean it is resolved**, and `git diff` shows nothing for it. A file absent at this position holds the commit's whole later version, with content from commits that now land later. Go back to the feasibility check in "Before the rebase starts", and stop and report unless the move is still feasible. Where the commit deletes the file, decide whether the deletion still holds here. Where it does, run `rebase.mts git rm <path>`.
8. **Where `status` shows any other unmerged path with no markers, rerere has replayed an earlier resolution.** Read `git diff` before continuing. rerere matches the conflict text, not the commit's purpose, so it can drop the side this rebase exists to bring back.
9. **Where the resolution makes the commit's message false**, write a corrected message to the repository's scratch directory and pass it with `--message-file`. Change only the sentences that went false, in the message's own words.
10. Run `continue`.

A stop that shows the same commit again did not advance. Read git's output above the status before trying anything else.

**Git and `stack-plan` write their hints for a person running git by hand.** Where one says to `git add` or run `git rebase --continue`, run this script's `continue`, which does both.

## At a restack stop

HEAD is the commit the brief entry names. Split it into the entry's parts, in the order the entry lists them:

1. `rebase.mts git reset -q HEAD^`, which leaves the commit's changes in the working tree.
2. For each part, stage its whole files with `rebase.mts git add -- <paths>`. Stage its hunks by writing them as a patch to the repository's scratch directory, then `rebase.mts git apply --cached <patch>`. Write the part's message to a scratch file, and commit with `rebase.mts git commit -F <file> --author=<author>`. Every part keeps the original commit's author, which `git log -1 --format='%an <%ae>' ORIG_HEAD` prints after the reset.
3. Check that `git status --short` shows nothing left over. A leftover change means the entry's parts did not cover the commit: stop and report.
4. Run `continue`.

## At an agent stop

**The message names a change and the commit that holds it.** Whoever planned the stop, the user or an agent writing the plan, marked it `agent:` because the change needs no judgement the message does not already give.

1. Make the change in the working tree. Where the message names text to replace, check it is there first. Where it is not, stop and report, because the plan was written against another tree.
2. Stage it with `rebase.mts git add -- <paths>`, and commit with `rebase.mts git commit -F <file>`, the message written to a scratch file in the words the stop gives.
3. Run `continue`.

A later commit that conflicts with the change is a conflict like any other: resolve it per "At each stop", keeping the change, as the stop's message may already say.

## After the rebase

`stack-plan verify` runs when the rebase finishes: `start` runs it on a rebase with no stops, and `continue` after the last stop. Read its conclusion:

- **The tree must match the pre-rebase tip.** Where it does not, report the files it lists and stop, per "When something goes wrong".
- **The "changed" entries must be exactly the commits you resolved at a stop, and "made at stops" must be exactly the brief's split commits and their parts, plus the commits made at `agent:` stops.** `verify` lists a split commit's old version there, beside the parts that replace it. Any other changed, dropped or added entry is a finding.

**Then run `compare <stamp>` with the stamp you noted.** `verify` lets the tree differ in any file changed at a stop, so a split that dropped a line passes it. The stat `compare` prints must be empty: wip holds the same code as when the run began. There are two exceptions:

- **A rebase onto a moved main** cannot keep the tree, and `verify` checks it in place of `compare`.
- **A change to the code the user asked for**, which includes the plan's `agent:` and user stops, where the report accounts for every file the stat lists and why it differs.

Any other line in the stat goes to "When something goes wrong".

Stop there. Do not test the branches, and suggest no command to run next: what follows the rebase is the user's.

## When something goes wrong

**Stop where you are, report what happened, and give the user the commands that undo the run.** Never run them yourself.

- Mid-rebase: `git rebase --abort`, then `stack-plan restore <stamp>`.
- After the rebase: `stack-plan restore <stamp>`.

`restore` puts back every branch, the notes, the stack-plan config and the plan file as the snapshot recorded them. A branch made since stays in place, and restore prints the command that deletes it.

## The report

- **Header:** whether the tree matched, and whether `compare` came back empty.
- **Body:** one numbered item per stop, naming the commit, the file and what the resolution kept, or for a restack stop, the parts it made.
- **Findings:** older breakage, each as `F1`, `F2` and so on, naming the commit that introduced it and the branches that carry it. Never fix one in this run.
