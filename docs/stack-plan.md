# stack-plan: moving commits from a wip branch into the stack below it

How to use `scripts/stack-plan` to decide which stacked branch each commit on a wip branch belongs to, keep that decision safe across rebases and aborts, and check the result afterwards. It is written for me returning to this after a while, knowing `git rebase -i` but not the details of this tool.

## Cheatsheet

`sp` is an alias for `stack-plan`, and zsh tab-completes its commands, the flags each one takes, and the refs after `-b`.

| Command | What it does |
| --- | --- |
| `sp export` | Replaces stackplan.txt. Commits with a note are put at the right place. Also rewrites `branchcommands.md`, as `sp gc` does. |
| `sp save` | Saves the file as notes on the commits. Add `-n` to see what it will do. |
| `sp preview` | Saves the file as notes, then previews the rebase. Add `-n` to write no notes either. |
| `sp apply` | Saves the file as notes, then rebases. Add `-f` to rebase despite a predicted conflict. |
| `sp continue` | Runs `git rebase --continue` after a stop or a conflict, then `verify` once the rebase is done. |
| `sp todo` | Shows what is left of the todo of the rebase in progress. |
| `sp prepare` | Records the pre-rebase tip, so `verify` works after a rebase you run by hand. |
| `sp verify` | Checks that the last rebase kept everything "as before", except the reordering. |
| `sp cut <b>` | Checks that dropping the branches up to `b` and rebasing the rest onto the base loses no work. `--apply` does it. |
| `sp cut <__b>...` | The same for only the named `__` branches, wherever they sit, once their extracted copies have merged. |
| `sp cut --merged` | The same for every `__` branch that has landed, without naming them. |
| `sp sync` | Checks putting each stack branch on its origin copy, with local work replayed on top, and dropping every merged branch, `__` branches included. `--apply` does it. |
| `sp extract` | Checks copying each `__` branch off the stack, onto its name without the prefix. `--apply` does it. |
| `sp extract --rebase` | The same, and rebuilds each copy that sits on an older base on its current tip. `--apply` does it. |
| `sp extract --from-copy <__b>...` | Checks rewriting each named `__` branch to take its copy's commits instead. `--apply` does it. |
| `sp extractable` | Lists the branches that could become `__` branches, as far as the text shows. `--upto <b>` tests only those up to `b`. |
| `sp mark <b>...` | Renames each branch to its `__` name, carrying its notes and the saved order along, and exports the plan with them as one block. Add `-n` to see what it will do. |
| `sp unmark <__b>...` | Undoes `mark`: deletes each extracted copy once it holds the same commits, renames the branch back, and puts it just above the `__` block. Add `-n` to see what it will do, and `-f` to delete a copy that differs. |
| `sp mode full` | Makes export list every commit, for reordering like a rebase todo. `short` switches back. |
| `sp snapshot` | Records every stack branch, wip, the notes, the config and the plan. Every rebase takes one first. |
| `sp restore` | Puts everything back as the latest snapshot had it. Add `-n` to compare only. |
| `sp gc` | Writes `branchcommands.md` with the `/pr-review`, `/pr-summary` and `pr-create` lines for each branch and extracted copy. |
| `sp pc` | Prints the command each branch and extracted copy needs to match origin, and nothing for the rest. |
| `sp recover` | Checks recreating the stack of a freshly checked-out wip from the open PRs. `--apply` does it. |
| `sp backup` | Takes a snapshot and pushes it to origin, in place of the previous backup of this wip. |
| `sp restore --origin` | Puts back the backup of the checked-out wip on a fresh clone. Add `-n` to compare only, and `-f` where wip has moved past the backup. |

To move a commit that sits in the wrong stack branch, add a `pick` line for it above the right branch's `update-ref`. In full mode its line is already there, so move that line instead.

To reorder commits within a branch in short mode, add `pick` lines for them above that branch's own `update-ref`. They go to the end of the branch in the order the file lists them.

To cherry-pick a commit from outside the stack into a branch, add a `pick` line for it above that branch's `update-ref`. "Adopting a commit from outside the stack" under step 2 has the rest.

To give a commit a new message, write a reword file, as "Rewording a commit" under step 2 describes. The next `preview` or `apply` picks it up.

To mark the top branches as still in progress, move the unfinished marker line above the lowest of them. A new branch then goes above the marker, below them. "Unfinished branches" under step 2 has the rest.

To mark the bottom branches as ready to leave the stack, move the waiting marker line below the top of them. A `wait <message>` line right above a branch's `update-ref` notes what it waits for. "Waiting branches" under step 2 has the rest.

To keep `/stack-review` from reporting a finding you keep on purpose, add an `accept <check>: <reason>` line right above the branch's `update-ref`. "Accepted review findings" under step 2 has the rest.

To have the next `apply` pause somewhere with a reminder, add a `stop <message>` line there. Right above a branch's `update-ref`, it pauses at the end of that branch. To pause after a commit that has no line in short mode, add `stop after <sha> <message>` anywhere above the untagged marker. "Stops" under step 2 has the rest.

The usual round is `export`, edit, `preview`, `apply`, `verify`. `save` alone is rarely needed, because `preview` and `apply` both save first.

To rebase without an editor, such as from a phone, add `--no-edit` to `apply`, and to `continue` after it. "Without an editor" under step 4 has the rest.

`e`, `s`, `p`, `a`, `c`, `v` and `x` are short for `export`, `save`, `preview`, `apply`, `continue`, `verify` and `extract`. `gc` and `pc` are short for `generate-commands` and `push-commands`. `-n` is `--dry-run`, `-f` is `--anyway` and `-b` is `--base`. A flag that does not fit the command is refused rather than ignored. `--verbose` fits every command.

## The problem it solves

Work lands on a wip branch sitting on top of a stack of feature branches, and every so often an interactive rebase moves those commits down into the branches they belong to. Remembering where each commit goes is the hard part, and an aborted rebase used to throw the whole plan away with it. `stack-plan` stores the plan as git notes on the commits themselves, so it survives an abort, a re-export and any number of rebases in between.

Notes rather than a `Target:` trailer in the commit message, because a note sits beside the commit instead of inside it. The final history carries no bookkeeping, and the SHAs are unaffected by tagging.

## What it relies on

`install.sh` sets these globally. Each one matters for a reason the script cannot show:

- `notes.rewriteRef refs/notes/target`, `notes.rewriteRef 'refs/notes/stackplan-stop*'`, `notes.rewriteRef 'refs/notes/stackplan-reword*'` and `notes.rewriteRef 'refs/notes/stackplan-tip*'` — git copies a note onto the rewritten commit on rebase and amend only for refs named here. Without the first, every rebase leaves the notes behind on the old SHAs, and the plan is lost the first time something below the commit moves. Without the others, a stop after a commit, a saved reword or a saved order within a branch is lost the same way. Those three are globs because git warns on every rebase about a plain ref name that does not exist yet, and each ref exists only once a stop, a reword or a rank has been saved.
- `rebase.updateRefs true` — the rebase todo gets an `update-ref` line per stacked branch, and the plan file borrows that shape.
- `rebase.missingCommitsCheck error` — a todo that leaves a commit out stops the rebase instead of dropping the commit.
- `rerere.enabled true` and `rerere.autoupdate false` — a conflict resolved once is replayed into the file on the next attempt, but left unstaged, so the rebase still stops and the replay gets a look before `git add`. A wrong replay is the risk, and step 4 says how to undo one. `stack-plan verify` below catches one that slipped through, for a rebase that only moves commits.

`install.sh` also links `scripts/` to `~/scripts`, which `.zshrc` puts on `PATH`, so `stack-plan` runs by name from any repository. `.zshrc` also defines the `sp` alias and the completion.

## The loop

Every step runs from inside the repository, with the wip branch checked out. `--base <ref>` (`-b`) changes the ref the stack sits on, and defaults to `origin/main`.

`--verbose` echoes each git command to stderr as `$ git …` before it runs. The trace then records what the tool did, such as writing notes, setting `stackplan.*` config and starting the rebase, and shows how each answer was reached. It also gives `verify`'s `range-diff` and `diff --stat` in a form you can rerun by hand. Without `--verbose`, only the results are printed. In a terminal the trace is dimmed and the results are coloured: branches cyan, SHAs yellow, and outcomes marked green `✓`, yellow `!` or red `✗`. Setting `NO_COLOR`, or piping the output, turns colour off.

### 1. Export the plan

```shell
stack-plan export
```

This writes `.agent-context/active-work-context/stackplan.txt`, beside `branchlist.md`. An existing file is copied to `stackplan.txt.bak` first. Success prints the path and how many commits are waiting and untagged.

The header carries two SHAs with separate jobs. `exported-at:` is the wip tip at export, and `save` uses it to tell commits added since from a rewritten branch. `pre-rebase:` is the tip before the last rebase `stack-plan apply` ran, and only `verify` reads it. Export copies `pre-rebase:` over from the old file, so exporting between a rebase and its `verify` leaves the comparison intact.

Export again after any rebase of the wip branch, because the file's SHAs are then gone and `save` refuses it. Commits that merely landed on top since the export leave the file usable, as step 3 describes. A re-export keeps only placements already saved as notes, and the edited file survives as `stackplan.txt.bak`.

### 2. Place each commit

The file is shaped like a rebase todo:

```text
# stack-plan for gramatus/wip on origin/main, exported 2026-09-26T13:54:08.513Z
# exported-at: c2db5abc775659028ed267814355ba53f1aa7047
# pre-rebase: bf0097a45ad1d2898dc1dc8ec57f9e6a1a8b16ab
# A pick belongs to the first update-ref below it. ...

pick acc88e23da docs(threat-model): record Azure DevOps token risk
update-ref refs/heads/docs/rewritten-threat-model
update-ref refs/heads/agents/instruction-rules
...
update-ref refs/heads/docs/usage
pick 64ea8ef896 TMP: add hook sharing stuff
# ---- untagged: move each line above the update-ref of its branch ----
pick 9a4e1943c1 WiP: harness-compat
```

Move `pick` lines, and `update-ref` lines when the stack itself should change:

- A pick belongs to the first `update-ref` below it. In the example, `acc88e23da` goes to `docs/rewritten-threat-model`.
- A pick between the last `update-ref` and the untagged marker stays on the wip branch. That is recorded too, so commits meant to stay, like the TMP ones, are already in place on the next export.
- A pick below the marker is untagged. Moving a tagged commit back below the marker removes its note.
- The order of the `update-ref` lines is the stack order. Moving one moves that branch, and its own commits go with it as a block.
- An `update-ref` line naming a branch that does not exist adds that branch to the stack, with the picks above it or empty. The rebase creates it.
- A `pick` line you add by hand, for a commit already in a stack branch, moves that commit. Above another branch's `update-ref`, it goes to the end of that branch. Above its own branch's `update-ref`, it goes to the end of its own branch, which is how short mode reorders commits within a branch. In the wip section, it leaves the stack and lands on wip, below the waiting commits. This is the way to fix a commit that landed in the wrong branch without switching to full mode.
- The picks above an `update-ref` end that branch in the order the file lists them, whether they move in from elsewhere or already sit there. The branch's other commits keep their order below them. To put a commit in the middle of a branch, list it together with every commit that should follow it.
- A `pick` line for a commit outside the stack adopts it: `apply` cherry-picks it into that branch, as a rebase todo would. "Adopting a commit from outside the stack" below has the details.

A move of a commit already in the stack is saved as a note, like a placement, and export shows it in its new section with `>>> [moved]`. From then on the file must keep its line, as for a waiting commit. To cancel the move, put the line below the untagged marker. Putting it back above its own branch's `update-ref` cancels the move too, but also sends the commit to the end of its branch.

The order of the picks ending a branch is saved as a rank per commit, a note in `refs/notes/stackplan-tip`, because the placement note names only the branch. `save` writes ranks only where the file's order differs from the one the rebase would take without them: the branch's own commits in their order, then the commits moving in, in history order. A pick for a commit that already sits at the end of its branch therefore saves nothing. Export lists a ranked commit of the branch's own above its `update-ref` with `>>> [tip]`, so the order survives a re-export and an aborted rebase. Deleting the line and saving removes the rank. Once `verify` passes, it removes each rank whose commit sits in a branch with no move still to run. In full mode the file's own order is the todo, so `save` removes every rank, and full-mode export lists ranked commits in their saved order.

Commits tagged in an earlier round are exported already sitting in their section, so the file only ever needs the new ones placed. The same goes for a stack order saved but not yet rebased, and for a saved stop. Export marks them the way the apply todo does: `>>> [moved]` after the hash of a pick whose note moves it into a branch, and a `# >>> [new branch]` or `# >>> [moved branch]` line above a branch the saved order adds or moves. A saved stop starts with `>>> [break]`. The markers show what was saved at export, not your edits since, and `save` ignores them.

Export also asks `gh` for the open pull requests and writes `# --- PRs stop here ---` above the first branch that has none. A pick placed above that line lands in a branch already under review. Export warns about a PR that sits above a branch with no PR, and about one whose base is not the branch below it. When `gh` cannot list the PRs, export warns and leaves the marker out.

Branches named with a `__` prefix are extract sources, which step 8 describes. Export writes a `# mirror:` line above each one, giving the state of its extracted copy, and `# --- Other stacks stop here ---` below the last one. It warns about a PR branch above a `__` branch, because pushing it would carry that branch's commits, and about `__` branches that do not form one block.

#### Unfinished branches

The plan file has a second marker, `# ---- unfinished: the branches below are in progress; add new branches above this line ----`, between the branches and the wip section. Every `update-ref` below it is an unfinished branch, which is work still in progress that should stay at the top of the stack. A new branch, such as one `/stack-review` creates for commits that fit no branch, goes above the marker, so finished work lands below the unfinished branches rather than on top of them. Placing a commit on an unfinished branch is still fine.

```text
update-ref refs/heads/feat/pr-merge-order

# ---- unfinished: the branches below are in progress; add new branches above this line ----
update-ref refs/heads/architecture-harvest

update-ref refs/heads/docs/more-measurements

pick 692f3ff99b TMP: add hook sharing stuff
# ---- untagged: move each line above the update-ref of its branch ----
```

`save` stores each unfinished branch as the git config key `branch.<name>.stackUnfinished`, which `git branch -m` moves along, as it does for `needs`. It lists each flag it sets as `unfinished` and each it clears as `finished`. Export writes the marker back above the lowest flagged branch, or right after the last branch where none is flagged. To finish a branch, move the marker below its `update-ref` line. To flag one, move the marker above it. A plan without the marker, such as one exported by an older stack-plan, flags no branch.

`save` refuses the marker below the untagged marker, or listed twice. It warns about a new branch below the marker, because that branch counts as unfinished too. Export warns when a flagged branch sits below one that is not flagged, because the marker then sits above the lowest flagged one, and the next `save` flags every branch below it.

#### Waiting branches

A third marker, `# ---- waiting for extraction stops here: the branches above it are ready to leave ----`, closes a block at the bottom of the main stack. Every `update-ref` between it and the last `# --- PRs stop here ---` or `# --- Other stacks stop here ---` line above it is a waiting branch: finished, and ready to leave the stack as a pull request of its own, whether or not it can leave yet. Step 8 describes leaving. The block sits directly above the `__` block, where `mark` puts the branches it renames, so marking a waiting branch moves it no further than the block's own edge.

```text
# --- Other stacks stop here ---
# needs: __feat/azure
# blocked: needs __feat/azure, __fix/better-main-reading, whose copies sit in separate stacks, and a pull request has one base (as of 2026-12-07)
wait the review of #41
update-ref refs/heads/fix/fixture-issues

# ---- waiting for extraction stops here: the branches above it are ready to leave ----
update-ref refs/heads/docs/more-measurements
```

`extractable --upto <branch>` flags every branch it tests as waiting, because naming the cut says they are ready, so a `/stack-extract` run fills the block without an edit. `save` stores each waiting branch as the git config key `branch.<name>.stackWaiting`, and lists each flag it sets as `waiting` and each it clears as `not waiting`. A `__` branch is never flagged. Export writes the marker back after the top flagged branch, or right above the bottom branch of the main stack where none is flagged. To flag a branch, move the marker below its `update-ref` line. To take one out, move the marker above it. A plan without the marker flags no branch. A plan exported when `gh` could not list PRs has no PR marker, so a `save` then counts every branch from the bottom of the stack up to the marker.

Three lines above a branch's `update-ref` say what it waits for:

- `wait <message>` is your own note. `save` stores it as `branch.<name>.stackWaitFor`, and export writes it back. Delete the line to forget it. It may sit on any branch, and only right above an `update-ref` or another `wait` or `stop` line there.
- `# blocked: <reason> (as of <date>)` is why `extractable` last found the branch could not leave. It writes the reason as `branch.<name>.stackBlocked` for each waiting branch it tests, and clears it from each one that can leave. A branch above `--upto` keeps whatever it had. `save` ignores the line, and forgets the reason when it clears the branch's waiting flag.
- `# needs: <branches>` lists the needs declared with `stack-plan needs`, on any branch. `save` ignores it.

`save` refuses the waiting marker below the untagged marker or the unfinished marker, or listed twice, and a `wait` line with no `update-ref` below it. `mark` forgets the flag, the note and the reason, which `git branch -m` would otherwise carry to the `__` name. It forgets the unfinished flag too, which would otherwise put the unfinished marker above the `__` branch and the waiting marker below it. `unmark` flags each branch it moves back as waiting, because it lands at the bottom of the main stack, where the block sits. Export warns when the flagged branches are not one block above the PR branches and the `__` block, because the next `save` flags every branch between that block and the marker.

#### Accepted review findings

An `accept <check>: <reason>` line right above a branch's `update-ref` records a `/stack-review` finding you keep on purpose, such as a docs branch that describes a policy a higher branch adds. `<check>` is the name of the review check, such as `standing-alone` or `cohesion`, and `<reason>` says what is kept and why. A branch may have several, each on its own line, mixed with its `wait` and `stop` lines:

```text
wait the review of #41
accept standing-alone: describes the portal policy ahead of feat/portal-permission-policy, on purpose
update-ref refs/heads/docs/architecture-standard
```

`save` stores them in file order as the multi-valued git config key `branch.<name>.stackAccepted`, and export writes them back. Delete a line and save to drop that finding. `git branch -m` carries the key along, and so do `mark` and `unmark`, because a rename leaves the branch's content as it was. `/stack-review` reads the lines and leaves out each finding they cover, and its report counts what it left out. `save` refuses an `accept` with no text, below the untagged marker, or with no `update-ref` below it.

#### Getting back in sync

Where something is out of sync, export ends its comment line with `→ <command>`, the command that brings it back. It names the check form, without `--apply`, so the check shows what would happen and prints the apply line itself. Export does not fetch, so what it says about origin is as of your last fetch.

- `# base:` in the header appears when `--base` has commits the stack lacks. Its command is `stack-plan sync` when no stack branch is on origin. Otherwise the line says that sync keeps the stack on origin's base and names no command, because sync moves only an unpushed stack onto the tip.
- `# origin:` above a branch without the prefix appears when the branch and its origin copy differ. It counts only the new commits on each side, leaving out those the other side holds under another SHA and those the base brought in. A branch with none on either side shows as `only rebased since the last push`. Where its PR merges as it is and no PR above needs the push, the line shrinks to `rebase not pushed` and names no command, because the push would only rerun CI. A conflict on its own PR, or a PR above that needs it pushed, keeps the full line and the push. A PR above needs it pushed when that PR's head on GitHub sits on the branch's local tip, as after pushing only the top of a rebased stack. The need carries down the chain of PR bases: every lower branch whose local tip the pushed one sits on, and that origin lacks, needs its push too, so one export names every push the stack needs. A conflicting PR counts from its local tip, because its own push is due anyway. The opposite case also keeps the push: a PR stacked on another PR whose head on GitHub lacks its base's tip on origin, as after pushing a rebased base but not the PR on it. GitHub then lists old copies of the base's commits as the PR's own, while it still merges. The line says `its PR sits on an old <base>`. A PR stacked on a branch whose push is due gets `goes with the push of <base>`, because it would sit on an old base once that push lands. Only the head of an open PR counts as a branch to push, so a local base branch behind origin never does. Where `gh` cannot list PRs, export cannot tell, and keeps the push. Origin commits with no local counterpart are new work, such as a review fix pushed on GitHub, and `stack-plan sync` brings them in. A counterpart is a local commit with the same `git patch-id`. A local commit with the same subject that adds and removes the same lines also counts, because a rebase past a change to the neighbouring lines alters the patch-id. Sync needs origin's stack to be one line. If a fix was pushed to a lower PR, the PR above still sits on the old commits, because GitHub does not rebase it. The line then says to rebase that PR onto the fix on GitHub first. Where origin only holds older versions of local commits, the command is `git push --force-with-lease`. That includes a commit you amended or dropped after pushing it, shown as `1 pushed commit changed or dropped locally`. It is told apart from new work by the branch's reflog: if the local branch has held origin's tip, nobody else has pushed since. Without such a reflog entry, as after it expired or the branch was made anew, the commit counts as new work on origin. Where both sides hold the same files under different SHAs, as when GitHub's Update branch rebased the PR and the local branch was rebased onto the same base, the line shows `same files as <origin copy>` instead of counts and names `stack-plan sync`, because a push would only rerun CI. A reword is the exception: the branch's own commits then hold a message that none of origin's own commits has. Where the branch's reflog has held origin's tip, the line shows `<n> commit message changed locally` and names `git push --force-with-lease`, because taking origin's commits would undo the reword. Where only the local side moved, it is a plain `git push`. A branch whose upstream origin deleted also gets `stack-plan sync`, which cuts it.
- `# mirror:` names one command per copy, in the order the copy needs them. A `__` branch that a saved plan adds but `apply` has not created yet has nothing to compare, so its line shows `<__branch> not created yet` and names only `stack-plan apply`:
  1. Origin has new work on the copy: `git branch -f <copy> <origin copy>` when the copy is behind it, and `git range-diff` to compare by hand when both moved. A pushed commit you changed or dropped locally is not new work, as for `# origin:`, and gets the push in item 5. The copy and its origin copy hold the same files under different SHAs, shown as `same files as <origin copy>`: `git branch -f <copy> <origin copy>`, which takes origin's commits instead of force-pushing identical content. A copy whose local commits hold a reworded message gets the push in item 5 instead, as for `# origin:`. Only origin commits from the lowest one with a local counterpart upwards count, and a counterpart is what it is for `# origin:`. The commits below it are the lower copy the origin copy sat on, such as one since squash-merged, and that copy's own line reports them.
  2. The copy holds commits the source lacks, with no counterpart and none the base holds: `stack-plan extract --from-copy <__branch>`. Where the source's tip holds all of them in other commits, as after a split, the line counts them as `held by <__branch> in other commits` and names `stack-plan extract` instead. Where a higher branch or wip holds them, as after moving a commit up the stack, it counts them as `now in <branch>, leaving <copy>` and also names `stack-plan extract`, whose `--apply` then takes `-f`.
  3. The copy does not exist, is behind, has extra commits a plain `extract` rebuilds, sits on landed commits, sits on an old lower copy, sits on a lower copy that was deleted, shown as `on a missing <copy>`, or sits on a higher branch's copy after a reorder, shown as `on <copy>, whose source sits above it`: `stack-plan extract`.
  4. The copy sits directly on an older base, shown as `on an old <base>`: `stack-plan extract --rebase`. Without a conflict, the rebuild is optional.

     Whatever the command, a copy whose PR GitHub reports as conflicting gets `conflicts with <PR base>`, so the PR needs a push of a rebuilt copy. The verdict is GitHub's own `mergeable` field, not a local merge, because local git merges some large renames that GitHub refuses. GitHub computes it lazily, so an export right after the base moves may not show it yet.

     The exception is a PR whose head on GitHub already sits on the local tip of its base, while origin's base is still older, as after a rebase where only the copy above was pushed. Pushing the base alone makes such a PR merge, so its line says `conflicts with <PR base> until <PR base> is pushed` and names no command of its own. The base's line, `# mirror:` or `# origin:`, adds `PR #<n> conflicts until this is pushed` before its push. Each lower base that must go with it adds `PR #<n> needs this pushed`, as does a base under a PR that merges but would otherwise carry the rebased copies of the commits below it.

  5. The copy differs from its origin copy only on the local side: the `git push` for it, as for `# origin:`, including the shortening to `rebase not pushed`. A copy whose origin branch was deleted gets `stack-plan cut --merged`. Where an earlier step names a rebuild, the line leaves out how the copy differs from origin, because the rebuild's `--apply` prints the push. It still shows them where origin holds new work.

#### Full mode

`stack-plan mode full` makes every later export list each commit since the base, not only the ones waiting on the wip branch. The file then reads like a complete rebase todo: reorder picks within a branch, move a commit from one branch to another, or out of the stack onto the wip branch. `stack-plan mode short` switches back, and `stack-plan mode` alone shows which one is active. The mode lives in git config as `stackplan.mode`.

The export marks the file with a `# mode: full` line, and `save` refuses a file exported in the other mode, so export again after switching. Every commit has to stay in the file exactly once.

Full mode also takes `fixup` (`f`), `fixup -C` and `squash` (`s`) in place of `pick`, as in a rebase todo. Either one folds the commit into the pick above it, so it has to follow a pick in the same branch rather than an `update-ref` line. A squash stops the rebase for the combined message. `save` removes the note from a folded commit, because that commit stops existing. `apply` records each fold in the file's `# folded:` line. `verify` then lists the range-diff entries those folds account for under "from folds", rather than as dropped or added, and the tree check still covers them.

Notes record which branch a commit goes to, but not its order within the branch. So in full mode `preview` and `apply` take the todo from the file itself, rather than from the notes. `save` still writes notes for the waiting commits, and for stack commits moved to another branch, and stores the order. Switching back to short mode then loses no placement. A re-export before `apply` does lose any reordering within a branch, except in `stackplan.txt.bak`.

#### Folding by subject

A commit whose subject starts with `fixup!`, `squash!` or `amend!` folds into the commit its subject names, as `git rebase --autosquash` would fold it. The subject is the whole instruction: `preview` and `apply` fold it in either mode, with no edit to the plan.

The text after the prefix names the target. Like git, stack-plan looks for it among the earlier commits since the base, in this order:

1. A commit with exactly that subject.
2. A commit whose SHA starts with that text.
3. A commit whose subject starts with that text.

Nested prefixes, as in `fixup! fixup! feat: x`, fold into the commit at the root. A subject that matches no earlier commit stays an ordinary commit, and `export` and `preview` warn about it. A subject naming a commit the base already holds is the usual case.

The outer prefix gives the verb. `fixup!` becomes `fixup`, which keeps the target's message. `squash!` becomes `squash`, which stops the rebase for the combined message. `amend!` becomes `fixup -C`, which replaces the target's message with the amend commit's message. Git leaves out the `amend!` line itself.

The fold goes straight after its target, and after any earlier folds into it. It follows the target wherever the target lands: in its own branch, or in the branch a waiting target moves to. The target's branch then counts as changed, so the rebase starts at the branch below it. `save` removes the note from a folding commit, and the rebase ignores it.

In short mode the plan file shows a folding commit only as a comment under its target's branch, such as `# fold fixup 56f119bbf5 fixup! feat(hooks): … → into 3a1c9e0b2d`. `save` ignores that comment. In full mode export writes the real `fixup`, `squash` or `fixup -C` line after the target. In either mode `save` refuses a folding commit listed as `pick`, and exporting again replaces that line.

Only `preview` and `apply` fold. `cut`, `sync` and `extract` replay a folding commit as it is.

#### Stops

A `stop <message>` line makes the next `apply` pause there and print the message, in either mode. Use it for work that has to happen at one place in the stack, such as a `yarn install` whose lockfile change belongs in a lower branch:

```text
pick 1a2b3c4d5e feat(vending): add the vending-react plugin
stop run yarn install and commit yarn.lock
update-ref refs/heads/feat/alz-vending-part1
```

The line after the stop decides where it goes:

- Right above an `update-ref`, it stops at the end of that branch. A commit made at the stop lands in that branch, because the branch is moved to wherever HEAD stands when the rebase reaches its `update-ref`.
- Right above the untagged marker, it stops at the end of the wip branch.
- Anywhere else, it stops after the pick above it, and after any commits that fold into that pick. That is git's `edit`: `git commit --amend` changes the commit, and a new commit follows it in the same branch.
- Two stops in a row are one stop, with the messages joined. `save` refuses a stop below the marker, a stop with no message, and a stop with no pick above it in its branch.

A `stop after <sha> <message>` line names its commit instead, so it works in short mode for a commit that stays in its branch and has no `pick` line. The SHA places it, not the line's position. It can sit anywhere above the untagged marker, and the lines around it neither place it nor are placed by it. It stops after that commit and after any commits that fold into it, as a stop after a pick does:

```text
# 2dc2e03ab0 fix(commitsign): put the branch back when fix stops
stop after 2dc2e03ab0 amend the codespace hunk out
```

The commit must be in `<base>..wip`. `save` refuses a commit that folds into another, by its subject or as `fixup` or `squash` in the plan, and a waiting commit listed below the marker. Where a commit has both a stop by SHA and a stop by position, the messages are joined into one stop, as for two stops in a row.

stack-plan treats every message alike, but `/rebase-resolve` reads its start. A message starting `agent:` is one the agent carries out itself, such as `stop agent: in docs/x.md replace "a" with "b" and commit it as "docs: say b"`. A message starting `restack:` is a split the skill planned from a restack brief. Any other message stops the run for you.

`save` stores the stops outside the file, so `export` writes them back. It marks each one as `>>> [break] stop <message>`, as it marks a saved move with `>>> [moved]`, and `save` ignores the marker. A stop at a branch's end is the git config key `branch.<name>.stackStop`, which `git branch -m` moves along, as it does for `needs`. A stop after a commit is a note in `refs/notes/stackplan-stop`, which follows the commit across rebases like its placement note. Deleting a `stop` line and saving removes the stop. In short mode, a stop after a commit that stays in its branch has no `pick` line to follow, so export writes it as `>>> [break] stop after <sha> <message>`, with the commit's subject in a comment above it. A plan file from an older stack-plan shows such a stop as a `# stop after` comment, and `save` refuses it, because ignoring the comment would remove the stop. Export again to get the new form.

A stop counts as a change to its branch, so the rebase starts low enough to reach it. In full mode it starts at the pick before the stop at the latest. `preview` lists the stops, and its replay runs straight through them.

`apply` writes each stop into git's todo as three lines:

```text
exec node …/stack-plan.mts _stop b:feat/alz-vending-part1
break
exec node …/stack-plan.mts _resume b:feat/alz-vending-part1
```

Git runs the first `exec` when the rebase reaches the stop, whoever ran the rebase or the last `--continue`. It prints the message and records HEAD in the plan's `# stops:` line. The `break` pauses the rebase. On `stack-plan continue`, or a plain `git rebase --continue`, the second `exec` records HEAD again, so `verify` knows what was done at the stop. A plan can hold any number of stops, and the rebase pauses at each one in turn.

Git records no rewrite for a commit amended at a `break`, so the amended commit loses its placement note. That only shows for a commit staying on wip, which the next export lists as untagged again.

A stop is one-shot. Once a rebase has got past it and `verify` passes, `verify` removes it. An aborted rebase keeps it for the next `apply`. `cut`, `sync` and `extract` build their own todos and ignore stops.

#### Rewording a commit

A reword file gives a commit a new message, in either mode. It lives in `.agent-context/active-work-context/rewords/`, one `.txt` file per commit, with any name. Line 1 is `reword <sha>`, and the full new message follows it:

```text
reword 3a1c9e0b2d
feat(hooks): block compound shell commands

The guard refuses `;`, `&&` and pipes, and names the shape that passes.
```

Writing the file is all it takes, so an agent can prepare a reword without commit rights. `save`, which `preview` and `apply` run first, reads every file in the folder. It finds the commit by its SHA among the commits since the base. If a rebase has rewritten that commit since, the SHA still names the old commit. `save` then takes the one commit since the base with the same subject. It stores the message as a note in `refs/notes/stackplan-reword` on that commit, then deletes the file. `save -n` and `preview -n` read the file and store nothing. A reword in a `__` branch reaches its extracted copy on the next `extract`, as step 8 describes.

`save` refuses the whole plan, as for any other problem, and leaves the files in place, when a file:

- has no `reword <sha>` line, or no message below it
- names a commit outside the stack whose subject no commit since the base has, or several have
- names a commit folded into the pick above it
- names the same commit as another file

Export marks a commit with a saved reword `>>> [reword]` after its hash. In short mode, a commit that stays in its branch has no line, so export shows the reword as a `# reword <sha> <old subject> → <new subject>` comment. `preview` lists each reword with its old and new subject.

`apply` writes the new message onto a commit that has the target's tree and the target as parent, with `git commit-tree`. No branch holds that commit. A `fixup -C` line for it goes after the target's pick and after any folds into the target. The new message therefore wins over an `amend!`. The target's branch counts as changed. The reworded commit keeps its author and its tree. `verify` counts the reword's range-diff entries under "from folds", and once it passes it removes the note from every commit that now carries its new message.

To call off a saved reword before `apply`, remove the note: `git notes --ref=refs/notes/stackplan-reword remove <sha>`.

#### Adopting a commit from outside the stack

A rebase todo can pick any commit, and so can the plan. Give a `pick` line the SHA of a commit that is not in `<base>..wip`, such as one on another branch, in another worktree or on no branch at all. `apply` then cherry-picks it into the branch whose `update-ref` follows the line, or onto wip when the line sits in the wip section:

```text
pick e82d277da test(alz): cover the alz_links.yml rules
update-ref refs/heads/__feat/alz-deep-links
```

`save` stores each adoption as the multi-valued git config key `branch.<name>.stackAdopt`, holding the full SHAs in file order. `git branch -m` moves it along, as it does for `needs`, so `mark` and `unmark` carry it too. A note would not work here: the commits from before each rebase keep copies of their notes, and those also sit outside `<base>..wip`. Export writes each adoption back as `pick <sha> >>> [adopted] <subject>`, and deleting the line and saving again cancels it.

`save` refuses an outside commit that git could not pick, or that would only repeat what is there:

- one the base already holds
- a root commit or a merge commit
- one whose `git patch-id` matches a commit already in the stack
- one listed as `fixup` or `squash`, because only `pick` adopts
- one below the untagged marker, since an outside commit has nothing to untag
- a `stop` right after it, which would sit on a commit the rebase replaces. Put the stop right above the `update-ref` instead.

In short mode an adopted commit goes at the end of its branch, after the picks moving in. In full mode it goes where its line is. Either way it counts as a change to its branch, so the rebase starts low enough to reach it. The original is left where it is: adopting is a cherry-pick, not a move. An adoption onto wip lands on top of the waiting commits, and the next export lists its copy as untagged.

`apply` records the adoptions in the plan's `# adopted:` line, which export carries over like `# folded:`. `verify` counts their range-diff entries as `adopted` rather than added. It pairs them by `git patch-id`, or by subject where a conflict resolution changed the patch. The tree may differ from the pre-rebase tip, but only in files the adopted commits change. Once `verify` passes it removes the config keys, so an adoption is one-shot like a stop. An aborted rebase keeps them for the next `apply`. `cut`, `sync` and `extract` ignore adoptions.

### 3. Save

```shell
stack-plan save --dry-run
stack-plan save
```

`preview` and `apply` both run this step first, so running it on its own is only for checking the notes before anything else.

The dry run lists the notes it would write, grouped under their branch, and the ones it would remove under `untag`. Without `--dry-run` it writes them to `refs/notes/target`. Success ends with `✓` and the number of notes changed, or `notes already match the plan`.

Commits made on top of the wip branch after the export are left untagged and listed as `left untagged, committed after export`. `save` then moves the file's `exported-at:` line to the tip it checked, which is the line it compares against next time. Place such a commit in a later round, or add its `pick` line to the file before saving.

`save` also stores the order of the `update-ref` lines in the repository's git config, as `stackplan.order`, and lists each branch that is new or moves. A branch still to be created is kept in `stackplan.new` until a `verify` finds it exists. The order stays saved after that, because branches sharing a commit, as an empty one does with the branch under it, have no order in git itself. Until a rebase follows the new order, the history still has the old one, so `save` also keeps the old order with each branch's tip, as `stackplan.built`. Which of two branches sharing a commit owns the commits below it then comes from that old order, as long as both still point at the tips it recorded. Without it, moving an empty branch below the branch it shares a commit with would take that branch's commits along. The `verify` after `apply` removes it. `save` lists the commits each moved branch takes along, or says it takes none.

`save` checks the whole file before writing anything, and on any problem it writes nothing and names the offending line. It refuses a stack branch whose `update-ref` line is gone or doubled, a new name that is already a branch outside the stack, and a new empty branch at the very bottom, which git could not tell from the base. Nearly every other refusal comes from the wip branch having been rewritten since export, and exporting again is the remedy.

### 4. Preview and apply

The agents must be idle before `apply`: they all share one worktree and one HEAD, so a commit made mid-rebase lands on whatever commit the rebase has reached and is carried along from there.

```shell
stack-plan preview
stack-plan apply
```

Both save the file as notes first, and stop there when `save` refuses it. `preview` then lists each move and the base it would use, and previews the rebase. It saves for real, so `apply` afterwards rebases exactly what it showed. `preview -n` writes no notes, so the preview uses the file's placements in their stead. That is the way to preview an edit before any note is written. The preview replays the planned todo in memory, one pick at a time: `git merge-tree --merge-base=<pick>^` applies each pick onto the simulated state so far, and `git commit-tree` records the result. It writes objects but moves no ref and leaves the worktree alone. It either reports that every pick applies cleanly, or lists every pick that would conflict. To get past a conflict it assumes you keep the pick's side: it redoes the merge with `-X theirs`, and takes the pick's whole version of any file that still conflicts, as a modify/delete does. Each conflict opens with the commit and the branch it lands on. Next come the commits that change the same files and that it now comes after or before, which in a reorder is nearly always the cause. Each of those shows its own branch too, or `base` for a commit the base already holds. Then each conflicted file, with the size of the conflict: how many marked regions, and how many lines they hold across both sides. The kind of conflict git reports is shown only where it is not plain `content`, such as `modify/delete`. A later conflict in files an earlier one shares is listed under it as `also conflicting`, because it may only follow from that guess. It names only the commits the earlier entry has not. The headline counts those as one conflict, and gives the number of picks they span. Where the commit now comes before commits on a higher branch, a closing `to keep the old order` line names the lowest branch that puts it after all of them again. That restores the order without promising a clean replay, and moving a whole branch is the other way out. The headline comes last, so the end of the output is the answer. `apply` runs the same preview first and rewrites nothing when it predicts a conflict. `stack-plan apply -f` (`--anyway`) goes ahead regardless, for a conflict you would rather resolve by hand. The preview cannot see resolutions `rerere` has recorded, so a predicted conflict may still resolve itself.

The rebase reads the notes and the saved order, not `stackplan.txt`, so what `save` wrote is what moves. Full mode is the exception, and its todo is the file's own sequence of lines. It rebases from the last commit where that sequence still matches the history. It records the wip tip in the file's `pre-rebase:` line and at the top of `stackplan-rebases.log`, then runs `git rebase -i --update-refs <base>` with itself as git's sequence editor. It builds the whole todo itself, branch by branch in the saved order: each branch's own commits, then the picks moving into it and its own ranked commits, in rank order, then its `update-ref` line. It swaps that in for git's todo only when both hold the same picks, and the preview replays the same todo. Then it opens the todo in the editor git would have used, with moved picks marked `[moved]` and reordered ones `[tip]` after their hash, and a `# [new branch]` or `# [moved branch]` comment above each branch that changes. Git ignores everything after the hash on a `pick` line, so the marker never reaches a commit message. Save and close to start the rebase. Empty the todo, or exit the editor with an error (`:cq` in Vim), to call it off. When the rebase finishes, `apply` runs `verify`.

The base is the branch directly under the lowest branch that changes, whether it receives a commit, moves or is new. When that is the lowest branch of the stack, the base is the commit where the stack leaves `--base` (`origin/main`), and the preview shows that commit. Moving the bottom branch therefore rebases the whole stack, but keeps it where it was on `origin/main`. Moving the stack onto newer `origin/main` commits is the work of `cut` and `sync`.

If git's todo and the planned one do not hold the same picks, the sequence editor names the difference and exits non-zero. Git then does not start the rebase. The `pre-rebase:` line already holds the new tip by then, because `apply` and `cut` record it before git runs, and that is intended: once you have run either, the tip before an earlier rebase is no longer the one to verify against. When a pick conflicts, the rebase stops as usual: resolve it, then run `stack-plan continue`. That runs `git rebase --continue`, and `verify` once the rebase is done, as `apply` would have. The same goes for a stop from the plan, and for an `edit` or `break` you add while reviewing the todo. Git exits 0 at such a pause, so stack-plan checks for a rebase still in progress and stops there instead of verifying. A plain `git rebase --continue` works too, but then nothing runs `verify` at the end, so run it yourself. Git moves the stack branches only after the last line of the todo, which is why `verify` cannot run as a final `exec` line.

#### Without an editor

`stack-plan apply --no-edit` opens no editor. It puts a `break` in front of the todo instead, so the rebase pauses before the first pick, with nothing moved yet. `stack-plan todo` then prints what is left of the todo, with the same markers the editor would have shown. `stack-plan continue --no-edit` starts the rebase, and `git rebase --abort` calls it off. To change the todo during the pause, edit the file that `git rev-parse --git-path rebase-merge/git-rebase-todo` names, because git reads it again on `--continue`.

`--no-edit` also runs git with `GIT_EDITOR=true`, so a squash or a resolved conflict keeps the message git suggests, as an editor closed unchanged would. Pass `--no-edit` to every `continue` of that rebase too, or the next squash or conflict opens the editor. The pause messages name the command with the flag. `cut`, `sync` and `extract --from-copy` take `--no-edit` with `--apply`, the forms that rebase.

#### When rerere replays the wrong resolution

rerere matches on the conflict text, not on what the commit is for. A conflict once resolved by dropping one side is resolved the same way next time, even when this rebase exists to bring that side back. A fixup that ends up empty is the usual sign.

When rerere has a resolution, git prints `Resolved '<file>' using previous resolution.` and writes it into the file. That is why there are no conflict markers, while `git status` still lists the file as `both modified`. Check it with `git diff` before `git add`.

To throw the recorded resolution away and resolve again, while the rebase is still stopped:

```shell
git rerere forget <file>
git checkout -m <file>
```

`forget` deletes the entry for this conflict, and `checkout -m` puts the markers back. Resolve, `git add`, `git rebase --continue`, and rerere records the new resolution in its place.

`forget` only works while the conflict is open. Once the rebase has moved on, the bad entry stays in `.git/rr-cache/` and replays on the next identical conflict. The lost change is still in the old commit, reachable from the SHA in `stackplan-rebases.log`.

### 5. Verify

```shell
stack-plan verify
```

For a rebase you run by hand, run `stack-plan prepare` first. It records the wip tip in the `pre-rebase:` line and in `stackplan-rebases.log`, as `apply` does, creating `stackplan.txt` if there is none. It also clears any `folded:` line, so folds from an earlier `apply` are not taken for this rebase's.

A rebase that only moves commits leaves the wip branch's final tree exactly as it was, and `verify` checks that in two ways. Any range-diff entries worth reading come first, under `Range diff changes`. The verdicts come last, under `Conclusion`, so the end of the output is the answer.

`git diff --stat <pre-rebase> <wip>` should be empty, and then it prints `✓ tree matches the pre-rebase tip`. When the tree differs, it lists the files and prints the command that puts the old tree back as uncommitted changes:

```shell
git restore --source=<pre-rebase> --staged --worktree :/
```

That is `restore` rather than `git checkout <sha> .`, because `checkout` only writes paths that exist in the source commit. A file that the rebase brought back, and that the old tip did not have, survives `checkout` unnoticed and is removed by `restore`. Read the stat before restoring: the list says where a resolution went wrong, and restoring first hides it.

A rebase by hand onto a newer base, such as `git rebase --onto origin/main origin/main` after a fetch, cannot keep the tree, because the base itself changed. `verify` notices when the merge base of the base and wip differs from the one the pre-rebase tip had. It then checks the rebase as a `cut` that drops no branch, and skips the tree check. The net change from the old fork to the pre-rebase tip must be the same on the new fork. The tip tree may change only in files where the new fork differs from the old one. A commit the rebase dropped because the new base already holds its change counts as `already in the base`. So does a run of dropped commits whose combined change, applied on the rewritten commit below the run, changes nothing. That covers commits that merged without a fix sitting below them in the stack, which conflict with the base one at a time. The same holds after `cut` and `sync`.

`git range-diff <base>..<pre-rebase> <base>..<wip>` then pairs each old commit with its rewritten version. `verify` prints a count per marker and the full entry for everything that is not `=`:

- `=` — the patch is identical. A moved commit normally shows this.
- `!` — the patch changed, and range-diff prints the diff between the two diffs beneath it. `verify` splits these in two. When only the context lines around the change differ, which is normal for a moved commit, it counts the entry as `context only` and prints just its header line. When the change itself differs, as after a conflict resolution, it counts it as `changed` and prints the whole entry.
- `<` — the commit was dropped.
- `>` — the commit is new.

The summary line starts with `✓` when no change differs, `!` when some did and are worth reading, and `✗` when a commit was dropped or added. After a clean reorder it reads `0 changed · 0 dropped · 0 added`. In a terminal the entries keep git's own range-diff colours.

Work done at a stop is expected, so `verify` sets it apart. It reads the two HEADs each stop recorded in the `# stops:` line. A commit made between them is counted as `made at stops` rather than as added. An amended commit's old version is counted there too, rather than as dropped. The tree may then differ from the pre-rebase tip, but only in files changed at a stop, and the tree verdict names them. A file changed at a stop and also changed wrongly elsewhere passes this check, so read the stop's commits in the range-diff.

Reading a printed entry: the body has two marker columns. The first compares the two versions of the patch (`-` only in the old, `+` only in the new). The second is the patch's own `+`, `-` or context space. A first-column `+` or `-` followed by a space is a context line that moved. A first-column marker followed by `+` or `-` is the commit's actual change differing, and that is the line to read.

When the tree matches and nothing was dropped or added, `verify` removes each stop the rebase got past, and the copies of its note the rebase made. It also removes the notes from every commit that has landed in the branch its note names, in one `git notes remove`, and then prints the tree verdict as its last line. Commits still waiting on the wip branch keep theirs. So does a stack commit whose move has not run yet, which is why a `cut` or `sync` between `save` and `apply` keeps it. The pre-rebase commits keep their own copies too, so resetting to a SHA from `stackplan-rebases.log` loses no placement. `verify --dry-run` only counts the notes it would remove.

### 6. Cut the stack once its bottom has landed

```shell
git fetch
stack-plan cut <branch>
```

Once the bottom branches have been squash-merged into the base, the stack should lose them and sit on the base instead. `cut` checks, without changing anything, whether dropping every branch up to and including `<branch>`, and rebasing the rest onto `--base`, would lose any work. Fetch first, because it compares against the base as it is locally.

Below the cut it checks each branch on its own, because a squash merge leaves only a branch's end state in the base. It merges the branch's changes into the base in memory, and reads the result:

- `✓ contained` — the merge changes nothing, so the base already has everything the branch did.
- `✗ would be lost` — the merge changes the listed files, so the base lacks part of the branch.
- `! can't tell` — the merge conflicts. Usually the base changed those lines again after merging them, so compare by hand.

Above the cut it replays the remaining commits onto the base, as `preview` does, and reports the first conflict if there is one. When everything applies, it compares the net change of `<branch>..wip` before and after, with `git patch-id`, which ignores line numbers. A file that ends exactly as on wip counts as already in the base rather than lost.

`stack-plan cut <branch> --apply` runs the same check, then does the cut: `git rebase -i --update-refs --empty=drop --onto <base> <branch>`, with the todo opened in your editor as for `apply`. It refuses when the check finds lost work, something it cannot tell, or a conflict, and `-f` (`--anyway`) cuts regardless. `--empty=drop` drops a commit the base already holds, which would otherwise stop the rebase.

Before rebasing, it records the pre-rebase tip as `apply` does, plus a `# cut:` line holding the old cut tip, the new base and the cut branches. `verify` reads that line, so after a cut it compares the commits above the old cut with those on the new base. In place of the tree check, which cannot match once the base has moved, it compares the net change as `cut` does. It also checks that the tip tree changed only in files where the new base differs from the old cut tip. A commit the rebase dropped because the base already holds its change counts as `already in the base`, not dropped. Once that passes, `verify` removes the cut branches from `stackplan.order` and prints the `git branch -D` that deletes them. It never deletes them itself. `prepare` and `apply` clear the `# cut:` line, so it only ever describes the latest rebase.

### 7. Sync with origin after GitHub rebased the stack

```shell
stack-plan sync
```

```shell
stack-plan sync --apply
```

When GitHub merges the bottom pull request of a stack, it rebases the ones above it, and every local branch then shows as diverged in `git-tools sync-check`. `sync` puts each stack branch back on its origin copy, and replays everything origin lacks on top. Its origin copy is the branch's upstream, or `origin/<branch>`. Like `cut`, it changes nothing without `--apply`, and `-f` (`--anyway`) does it despite a finding. It first runs `git fetch --prune origin`, so it compares against origin as it is now. `--no-fetch` skips that, for working offline or for comparing two runs against the same refs.

It sorts every commit since the base, bottom to top, by its `git patch-id`, which a rebase leaves unchanged:

- A local commit whose change origin holds under another SHA gives way to origin's copy. Origin's copy is taken whole, so a review fix pushed on GitHub comes along too.
- A local commit origin lacks stays in its branch, on top of that branch's origin commits. It is listed as `kept local`. The branches above it then differ from origin again, and need a force push.
- A branch that is not on origin, and the wip branch, have their commits replayed above the branch below them. The wip branch's own origin copy is left alone.
- Origin's stack is the run of origin branches, counted from the top down, where each sits on the one below. A branch below that run is cut, because origin's stack has moved past it. That holds whether origin deleted the branch after merging it or still has a copy left behind. A branch that origin's stack still sits on is kept. Each cut branch gets the same containment check as `cut`. A branch the base does not plainly contain is listed with its files, as a finding to compare by hand. A squash merge that review changed, or lines the base changed again since, cause that. A cut branch keeps its old tip, so its commits stay reachable.
- When no stack branch is on origin, origin's stack is empty. The branches cut are then the bottom run of branches without the prefix whose upstream origin deleted, because a branch that was pushed and then deleted has merged. A branch that was never pushed has no upstream, so it is never cut this way. The rest of the stack moves onto `--base`, as after a `cut`. It does that even when nothing is cut, so `sync` also brings an unpushed stack onto newer `--base` commits. Only a stack that already sits on the tip of `--base` has nothing to sync.
- A `__` branch that has landed is dropped wherever it sits, by the test `cut --merged` uses. Its commits become `drop` lines and it keeps its old tip. When origin's stack sits on an older base that lacks the branch's change, the branch stays until that base moves, because dropping it would take the change out of the tip.

It refuses when origin's branches do not sit on one another in stack order, or when origin's stack holds a merge commit. It reports a finding when you reworded a commit or changed its author after pushing it, because syncing would bring back origin's version, and pushing is what you want. A commit that differs from origin's copy only in its base or its dates is not a finding: syncing it is safe and avoids the CI runs and reset approvals a push would cause.

It also compares origin's stack with the base. Where the local stack sits on a newer base than origin's, it lists the base commits that syncing takes out from under the stack. Where origin's stack would conflict on merge into the base, it names the lowest conflicting branch and its files. Syncing leaves that conflict in place, and a rebase onto the base followed by a push is what fixes it. Neither is a finding, because syncing loses no work either way. It also reports one when the in-memory replay predicts a conflict.

When the replay is clean, two checks stand in for the tree check, which cannot match once the base has moved. The net change from the topmost origin branch up to wip must be the same before and after, as after a `cut`. A landed `__` branch it drops sits above that branch, so it compares each run of kept branches on its own, as `cut <__branch>` does, and the dropped branch's files never reach the comparison. The tip tree must also be unchanged, except in files where origin's copy of the stack differs from yours. A file that changes anywhere else means work went missing or appeared on the way, and it is a finding. When the tip tree is identical to the old one, a cut branch the containment check could not clear loses nothing either, so its flag stops counting as a finding.

`--apply` runs `git rebase -i --update-refs --empty=drop --onto <onto> <fork>`. `<onto>` is where origin's lowest branch leaves the base, and `<fork>` is where the local stack does. Git's todo then holds exactly the local commits. The planned todo picks origin's commits, which git reuses unchanged where their parent matches, so a branch with nothing kept local ends up identical to origin. Each commit giving way is a `drop` line, which `rebase.missingCommitsCheck error` requires. Local commits kept in an origin branch carry `>>> [local]` after their hash.

It records a `# sync:` line, which works like the `# cut:` line, and a `# sync-runs:` line holding the runs above the topmost origin branch. After a sync, `verify` compares the old stack with the new one from where each leaves the base. It counts commits only origin had as `from origin`, and a dropped commit whose change origin holds as already there. It then runs the two checks the preview ran, on the real result, taking the runs from the `# sync-runs:` line. Cut branches are then removed from `stackplan.order` as after a cut, and the extracted copies that sat on a dropped `__` branch are rebuilt. When origin's stack was empty, it records a `# cut:` line instead, whose old range starts at the fork, and `verify` checks the result as after `cut <__branch>`. Either way it also records a `# cut-runs:` line, as `cut <__branch>` does, so the cut and dropped branches' commits never reach range-diff. With no origin stack, the net-change check in the preview and in `verify` uses these runs, as `cut <__branch>` does.

### 8. Extract branches that need not be stacked

```shell
stack-plan extract
```

```shell
stack-plan extract --apply
```

Some branches in a stack do not depend on the branches below them, and could be pull requests of their own on the base. `extract` lets such a branch leave the stack while wip keeps its commits. Inside the stack the branch keeps a `__` prefix, as in `__skills/foo`, and is called an extract source. Its extracted copy is the branch named without the prefix, `skills/foo`, and it sits on the base rather than in the stack. The prefix is reserved for this, so every `__` branch in the stack is an extract source.

`stack-plan extractable` finds the candidates. It tests each branch above the PR branches and the `__` block. It changes nothing but the waiting state, as "Waiting branches" under step 2 describes: with `--upto` it flags each branch it tests as waiting, and it keeps a dated reason for each waiting branch that cannot leave. A branch is a candidate when two in-memory replays are clean:

- Its own commits replayed onto `--base`. When that conflicts, it adds the branches below that change the conflicting files, under any name those files had since the base, and tries again, so a branch that needs another one is reported together with it. Once the replay is clean, it drops each added branch, bottom up, whose absence still leaves it clean, so a branch that only touches the same file elsewhere does not join. A needed branch that has a PR makes the branch no candidate, and the reason ends with the `stack-plan mark` line that marks that PR branch and every one below it, so the branch can stack on it. A needed branch in the `__` block becomes the bottom of the branch's chain, so the branch stacks on that branch's extracted copy. The output shows that member as `marked already`, `--json` gives it `marked: true`, and the `mark` line leaves it out. The chain is the whole `__` chain that branch sits in, as `extract` works it out, and the branch goes where `extract` would put its copy: on the top of the line of copies above its nearest need. A `__` branch whose copy already sits on a lower `__` branch's copy needs that branch, because `extract` keeps the copy there, so the copies of one PR stack form one chain even where nothing in the text links them. A branch that needs `__` branches whose copies sit in separate stacks, such as two PR stacks on the base, is no candidate, because a pull request has one base. It can leave once all but one of those stacks have merged.
- The stack replayed with the branch, and any branches it needs, moved to just above the PR branches and the `__` block. That is the todo a `preview` of the move would run.

Candidates that need each other form a chain, and the output groups them that way. It lists the branches that stand alone first, then each chain in stack order with what each member needs, then the branches that cannot leave. New copies in a chain are made in the order of the `__` block, each on the top of the line above its nearest need, so keep a member above what it needs and above any copy it should follow. A member whose nearest need has two lines of copies above it, such as a PR stack and a plain PR off its middle, cannot leave, and the reason names the `stack-plan needs` line that picks one. So does a member whose needs sit on separate lines, such as a `__` branch's copy and a candidate that stands on the base alone, because the line above its nearest need leaves the others out. The reason names the `stack-plan needs` line that joins the two lines. Each member's start and replay come from replaying the line it would sit on. It ends with the `stack-plan mark` line that marks the candidates. A clean replay only shows that the text applies, not that the code still builds: a branch can still call something a branch below it adds. Each candidate's line ends with `replays to <sha>`, the in-memory commit its replay onto the base ends at. `--json` prints the same result as JSON, with each chain member's start and replay commits, and under `on` the member it would sit on. `--upto <branch>` tests only the branches up to and including `<branch>`, and lists the ones above it as not tested, under `untested` in the JSON. A branch above the cut can need two branches below it that need nothing from each other. Without `--upto`, its chain joins them, and the replay commit of the upper one then holds the lower one's change too. The `/stack-extract` skill checks that commit out in a scratch worktree, runs the typecheck and build there, and reads the change for what it uses from below.

A branch can need another without any text conflict, such as a link to a file the other one adds. `stack-plan needs <branch> <needed>...` records that, and `extractable` and `extract` then treat it like a need a conflict found. The branch joins the needed branch's chain, its replay starts on that branch's replay, and its extracted copy goes on that branch's copy. The output marks such a need `(declared)`, and `--json` lists it under each member's `declared`. A declared need brings its own declared needs along. `needs` refuses a branch that is not in the stack or sits above the one that needs it. Naming no others shows what is recorded, and `--clear` forgets it first. The record is the multi-valued git config key `branch.<name>.stackNeeds`. `git branch -m` moves it along, so it follows `mark`'s rename, and a needed branch matches with or without its `__` prefix. A need no longer in the stack counts as landed. A declared need that sits above its branch after a reorder, or that may not join, makes the branch no candidate.

The `__` branches go in one block directly above the branches that have PRs. `stack-plan mark <branch>...` gets them there:

- It renames each branch to its `__` name.
- It rewrites the note of each waiting commit placed in the branch, and the saved order in `stackplan.order` and `stackplan.new`, all of which name branches. A plain `git branch -m` leaves them naming the old one.
- It saves the order with the marked branches as one block directly above the PR branches and any `__` block already there, in stack order, so each chain keeps its order.
- It exports the plan, keeping the earlier file as `stackplan.txt.bak`.

It refuses a branch that is not in the stack, already has the prefix, or whose `__` name is taken.

A branch with a PR can be marked from the bottom of the stack up. Every branch below it must be a PR branch marked in the same call, or a `__` branch whose copy sits at its tip. Such a branch keeps its place in the stack, and `mark` creates its copy at the branch's tip, so the copy is the same commits and the PR goes on without a push. The upstream moves to the copy, because `git branch -m` takes it to the `__` name. `extract` then reports the copy as up to date, and branches that need it stack on it like on any `__` branch.

`-n` prints the renames and the moves without making them. Then run `preview`, `apply` and `verify`. The preview also tells you whether the branch depended on something it now sits below, because that shows as a conflict. It cannot tell whether the branch depends on the PR branches that stay below it. `extract` checks that part.

`stack-plan unmark <__branch>...` takes a branch back into the main stack. It deletes the extracted copy, renames the branch to its name without the prefix, and saves the order with it directly above the `__` block, as the bottom of the main stack. It carries the notes and the saved order along as `mark` does, then exports the plan. The copy is deleted only when it holds exactly the source's commits, matched by `git patch-id`, so run `extract --apply` first when the copy is behind. A copy with an open PR is deleted only when it sits at the source's tip, as `mark` leaves a PR branch's copy. The renamed source then takes the PR back with the upstream, and keeps its place in the stack. It refuses any other copy with an open PR, a copy holding commits the source lacks, and a copy that another `__` branch's copy sits on, unless that branch is unmarked too. A copy that sat on a lower copy since deleted still matches: the commits it holds from that lower copy's source do not count as its own. `-f` (`--anyway`) deletes a copy whose commits differ all the same, and prints the `git branch` that restores it. A copy on origin is left there, and the output names it. `-n` shows the deletions, renames and moves without making them. Then run `preview`, `apply` and `verify`.

`extract` changes nothing without `--apply`. It works through the `__` branches from the bottom up:

- An extracted copy that does not exist yet but has an open PR, as when its local branch was deleted, is put back at the source's tip, as `mark` made it. A replay would give the PR new SHAs. The branch below must be a `__` branch whose copy sits at its tip, or there must be none, and otherwise it is a finding. `--apply` also sets the copy's upstream to its origin branch. Export's `# mirror:` line shows such a copy as `not extracted · PR #<n>, goes back at the tip`.
- An extracted copy that does not exist yet is made by replaying the source's own commits. It first works out the chains among the `__` branches, the same way `extractable` does, counting an existing copy's place on a lower copy as a need. A branch that stands alone goes on `--base`. A branch in a chain starts at the copy of its nearest need, the highest branch below it that it needs, and walks up through the copy sitting on that one until no copy sits on top. It goes on that top copy, because GitHub adds a stacked pull request only at a stack's tip, and the copy holds everything it needs. A side copy that sits lower in the line, such as a plain PR off the middle of a PR stack, is never in the way. The walk stops below a copy whose source sits above the branch and needs it, so a branch such a copy is declared to need goes into the middle of the line, under that copy, which is then rebuilt on it. Where two copies sit on the same one along the walk, the line forks, and that is a finding naming `stack-plan needs <branch> <__branch>` to pick a line. So is a line that leaves out one of the branch's needs, because that need sits on another line: the finding names the `stack-plan needs` line that joins them. So is a top copy whose source sits above the branch in the `__` block: move the branch above it. A branch that needs something outside the block is a finding, and so is one that needs copies already sitting in separate stacks.
- An extracted copy that exists gets the source's commits that it lacks, matched by `git patch-id`, replayed on top. That only moves it forward, so its PR needs no force push. If the copy holds commits the source lacks, such as a review fix pushed on GitHub, that is a finding, and the branch is left alone until those commits are in the source too. `extract --from-copy` brings them in, and the check then prints that command in place of the `To do it` line, so take them first and run `extract` again. The finding lists only the commits the base does not hold, and counts the rest, which are usually lower copies that have landed. A commit paired by the next bullet is not a finding.
- An extracted copy whose extra commits each have a counterpart in the source is rebuilt on the same fork, with the source's version in place of each. That is the case after you resolve a conflict in the `__` branch, because the resolution changes the commit's patch-id. A copy commit pairs with the source commit the copy lacks that has the same subject, and only where that subject is unique on both sides. Any commit left unpaired makes the whole branch a finding, as above. The check lists each pair as the copy's SHA, an arrow and the source commit, so run it without `--apply` first and look for a copy commit that holds more than its counterpart. Rebuilding rewrites the branch, so `--apply` ends by printing the `git push --force-with-lease` its PR needs. A rebuild that would leave the copy's files exactly as they are is skipped, and the copy shows as up to date. That is the case where the source's versions differ only in context lines, such as after a branch below the source in the stack rewrote the lines next to them, and pushing it would only rerun CI. Export's `# mirror:` line runs the same comparison in memory, so it shows such a copy as up to date too.
- An extracted copy holding a commit that the source has since reworded is rebuilt on the same fork, with the source's message. `git patch-id` ignores the message, so the reworded commit still counts as one the copy holds. `extract` therefore also compares the full message of each such pair. The rebuild changes no file, but it is not skipped as the rebuild above is. Where origin still holds the old message, `--apply` ends by printing the `git push --force-with-lease` the copy needs, and the check notes it as `for the message only`. That push reruns CI and may reset a PR's approvals, but the message is what lands on the base when the PR merges, so the push is not left out the way `rebase not pushed` leaves one out. Export's `# mirror:` line shows such a copy as `<n> commit with an old message` and names `stack-plan extract`.
- An extracted copy holding commits the source has since split or moved is rebuilt without them. That is the case after you split a commit in the stack and move one half to a lower `__` branch, because neither half pairs with the original. It takes every copy commit left unpaired to be in the source's tip already, so that merging it there changes nothing. Where that merge conflicts, because the source changed the lines next to the commit's own, the commit still counts as held when the source's tip has every line it writes, where it writes them. A commit that only removes lines cannot pass that second test. The check lists each one as dropped. Where any unpaired commit fails that test, all of them stay a finding, as above, and `--from-copy` is the remedy.
- An extracted copy holding commits you have since moved to a higher branch, or to wip, is rebuilt without them too, because the copy follows its source. The test is the one in the bullet above, run on the tip of each branch above the source in turn, and the lowest tip that holds the commit is where it now sits. It compares content, so a commit reworded or replayed past changes to the lines next to it still counts. Where a later commit rewrote lines an earlier one added, no tip holds the earlier one alone, so the commits are then tested as one change. Each one is listed as `leaves <copy>; it now sits in <branch>`. The PR loses those commits on the next push, so the rebuild counts as a finding, and `--apply` takes `-f` to make it. Where any unpaired commit sits nowhere in the stack, all of them stay a finding, as above.
- An extracted copy that sits directly on the base, where its source has since come to need a lower `__` branch, is rebuilt where a new copy would go: on the top of the line above its nearest need. That is the case after a rebase puts a new `__` branch below the source, and the source's commits now build on it. Each own commit is replayed in the source's version, followed by any source commits it lacks, and `--apply` ends by printing the `git push --force-with-lease` its PR needs. The same goes for a copy that sits on a lower copy, where its source has since come to need a `__` branch above that one, such as one declared with `stack-plan needs` after it slipped in between: the copy moves up onto that branch's copy, and the copies above it are rebuilt in turn. Export's `# mirror:` line shows such a copy as `on <copy>, below <copy>, which it now needs` where the need is declared and its copy exists. GitHub keeps a PR's base when its head moves, so the check and `--apply` end by listing each PR whose base to change by hand. A copy that lacks the copy of a need neither case covers, such as one on another line of copies, is a finding: the check names the `stack-plan needs` line that joins the lines, or says why the copy cannot move. Export's `# mirror:` line shows such a copy as `lacks <copy>, which it now needs` where the need is declared, and names `stack-plan extract`.
- An extracted copy that sits on the copy of a lower `__` branch, where that lower copy has moved since, is rebuilt. That includes a lower copy that an amend or a rebase rewrote, which `git merge-base --fork-point` finds through the lower copy's reflog. Its own commits are replayed onto the lower copy's new tip, followed by any source commits it lacks. Each own commit is replayed in the source's version, where it has one by `git patch-id` or by subject as in the rebuild above, because that version already sits on the lower branch's new commits. The copy's own version may conflict there even where `git patch-id` counts the two as one, since it ignores hunk headers and line numbers. Rebuilding rewrites the branch, so `--apply` resets the local branch and ends by printing the `git push --force-with-lease` its PR needs. Export's `# mirror:` line shows such a copy as `on an old <branch>`.
- An extracted copy that sits on the copy of a higher `__` branch is rebuilt where a new copy would go. That is the case after a reorder moves its source below branches whose copies it was built on, in the older order. Its own commits are those above that higher copy. A commit of its own the source lacks, such as one half of a split, is dropped where the higher source's tip already holds it, as for a split commit above. A copy whose tip sits inside a lower copy, as the bottom of such an old line does, does not count as sitting on that lower copy. The copies chained above are then rebuilt on it in turn. `--from-copy` refuses such a copy, because taking it would bring in the commits the stack already holds above it. Export's `# mirror:` line shows it as `on <copy>, whose source sits above it`.
- An extracted copy that sat on the copy of a lower `__` branch that has since been deleted is found by its commits: its bottom run matches that branch's commits by `git patch-id`. `extract` makes the lower copy anew and rebuilds this one on it. Export's `# mirror:` line shows such a copy as `on a missing <branch>`.
- An extracted copy that sits on commits the base already holds is rebuilt where a new copy would go: on `--base`, or on the top of the line above its nearest need. That happens when a lower member of its chain merged and was cut. Its own commits are the run at its tip that match the source by `git patch-id`, or by subject as in the rebuild above, and the commits under that run must merge into the base, or into an earlier base commit since the copy's fork, without changing it. The earlier commit covers a base that has edited the same lines again since they landed. Where no base commit passes that test, as when the squash merge carried a review fix the copy lacks, the commits still count as landed where GitHub lists each of them in a PR merged into the base since the copy's fork. A commit matches by its SHA, or by a subject that is unique both under the copy's own commits and among those PRs. Export's `# mirror:` line shows such a copy as `on landed commits`.
- A `__` branch whose unprefixed name is also a stack branch above it is a finding. A branch of that name at or below it counts as its copy, as `mark` leaves one at a PR branch's tip.

An extracted copy that sits directly on the base only moves forward, so it stays on the base it was made on. `stack-plan extract --rebase` rebuilds each such copy on the base's current tip, so fetch first. Its own commits are replayed there, followed by any source commits it lacks, and the copies chained above it are rebuilt on it in turn. A copy already on the tip shows as up to date, and one holding commits the source lacks is a finding, as above. Like every rebuild, `--apply` moves only the local branches and ends by printing the `git push --force-with-lease` their PRs need.

The replay writes real commits, keeping each commit's author, author date and message, and stops at the first conflict. It signs every commit it writes, and fails when git has no signing key, because the org requires signed commits. `--apply` then moves each extracted copy with `git update-ref`, which refuses if the branch was created or moved since the check. It runs no rebase and leaves the worktree and the stack alone, so the agents need not be idle. `-f` (`--anyway`) moves the branches that came out clean despite a finding elsewhere. Run it again whenever a `__` branch gets new commits; a second run adds only what is new.

`--apply` ends with `To bring origin in line:` and one command per copy that differs from origin, including copies this run left alone: `git push -u origin <copy>` for one never pushed, `git push origin <copy>` for one that moved forward, and `git push --force-with-lease origin <copy>` for a rebuilt one. A rebuilt copy that ends on the same files as its origin copy gets `git branch -f <copy> <origin copy>` instead. Where origin holds new work or its branch was deleted, the line is the command the `# mirror:` line names instead of a push. The check prints the same list when it has nothing to move. Copies whose `__` branch has landed are left out.

#### When the copy should win

```shell
stack-plan extract --from-copy __skills/foo
stack-plan extract --from-copy __skills/foo --apply
```

By default the source wins, as described above. `--from-copy` turns that round for the `__` branches you name. Each named branch takes its copy's commits, and the stack above it replays unchanged. Use it for a review fix pushed to the copy, or for a conflict you resolved on the copy rather than in the stack.

For each named branch:

- A source commit paired with a copy commit is dropped, and the copy's version takes its place. Pairing works as in the rebuild above: same subject, unique on both sides.
- Copy commits with no counterpart in the source are picked onto the top of the branch, marked `>>> [copy]` in the todo.
- Source commits the copy lacks stay where they are, and the check lists them. A plain `extract` adds them to the copy afterwards.
- A copy that sits on commits the base already holds is a finding. Run a plain `extract` first to rebuild it.
- A copy that sat on a lower copy since deleted gives only the commits above that lower branch's run, found as `extract` finds them.

The rebase starts at the tip of the branch below the lowest named one, so nothing below it moves. Like `apply`, it previews the replay in memory and refuses on a predicted conflict unless you pass `-f`. Like `sync`, it also checks the result before rewriting anything:

- Each named branch's net change must equal its copy's. Files touched by source commits the copy lacks may end differently, and the check lists them for a look by hand.
- Every other branch above, and wip's own commits, must keep the net change they had.
- The tip tree may change only in files where a taken copy differs from its source.

`--apply` records a `# from-copy:` line, and `verify` reads it to run the same checks on the real result. In the range-diff it counts the copy's commits, and the source commits they replaced, as `from the extracted copies` rather than as changed, dropped or added. Unlike a plain `extract`, this rewrites the stack, so the worktree must be free. The copies do not move: afterwards a plain `extract` reports them as up to date.

Once an extracted copy has been squash-merged, `extract` reports its `__` branch as already in the base, or as merged on GitHub, and leaves it alone. Fetch, then take the branch out of the stack with `cut`:

```shell
stack-plan cut __skills/foo
```

```shell
stack-plan cut __skills/foo --apply
```

`stack-plan cut --merged` names them for you. It picks every `__` branch that has landed by the first test below, and lists each one it leaves out because the content check can't tell. A branch whose extracted copy has an open PR has not landed, so it skips the content check and is not listed. The rest goes as for named branches, and `stack-plan cut --merged --apply` does it. `sync` drops landed `__` branches the same way, and also cuts merged branches of the main stack, the ones without the prefix, and puts the branches above them back on GitHub's rebased copies.

Given `__` branches, `cut` drops only those, wherever they sit, rather than everything up to them. It refuses a name without the prefix among them. It checks three things:

- Every branch below the lowest named one is a `__` branch. Those are never pushed, so moving them onto the base rewrites no branch with a PR. A branch without the prefix below is a finding, and cutting it first is the remedy.
- Each named branch has landed. `gh` decides first: a copy whose PR merged after the copy was made counts as landed. The merge time ties the PR to the copy, because review fixes and GitHub's rebases change the PR's head, and an older PR may have used the same branch name. The PR's head must also hold every commit of the source, matched by `git patch-id`. A source commit that differs from its PR version only in context, as when a branch below it in the stack changed the lines around it, pairs with that version by subject as in `extract`'s rebuild. It counts as held where the PR's commits, with the source versions swapped in, end on the head's tree. A commit added to the source after the PR's last push merged nowhere, so GitHub's answer does not count, the commits it lacks are listed, and the content check decides. When the head is not local, `cut` fetches `refs/pull/<n>/head`. Otherwise the base must contain the branch, checked on its own as `cut` checks a branch below the cut. That content check says "can't tell" when later merges changed the same lines again, which is why GitHub's answer comes first.
- The rest of the stack replays onto the base in memory without a conflict. Each run of branches it keeps has the same net change as before, apart from files that end as they did on wip. It compares run by run, so the files of the dropped branches never reach the comparison, where a large branch such as a fixtures refresh costs a git call per file. A file that ends differently and that the base also changed under the run is "can't tell", not lost, because the two changes may simply sit side by side. `cut` prints a `git diff` for each such file, from the old wip to the replayed result. Read it, then drop with `-f`. The tip tree changes only in files where the base moved since the stack left it.

`--apply` then runs `git rebase -i --update-refs --empty=drop --onto <base> <fork>`, where `<fork>` is where the stack leaves the base. The todo has a `drop` line for each commit of the named branches and leaves out their `update-ref` lines, so those branches keep their old tips. It refuses on a finding, and `-f` (`--anyway`) drops regardless. It records a `# cut:` line whose old range starts at the fork, and a `# cut-runs:` line holding the old and new ends of each run of branches it keeps. `verify` then range-diffs each run on its own, so the dropped commits never reach range-diff, where a large one such as a fixtures refresh can take many minutes to pair. It runs the same two checks on the real result, the net change again run by run. Once they pass, it removes the named branches from `stackplan.order`. It then rebuilds every extracted copy that sat on the copy of a cut branch, as `extract` does, along with the copies chained above them. It leaves a copy alone where its extra commits pair with source commits by subject, as in `extract`'s rebuild. It lists each pair and names `stack-plan extract`, whose check shows the replacement before `--apply` makes it. Last, it prints the `git branch -D` that deletes the cut branches and their extracted copies. `verify --dry-run` only reports the rebuilds. The rebuild moves local branches only, so a rebuilt copy's PR needs a force push, and a PR whose base was a merged copy needs its base changed by hand.

### 9. Snapshot and restore

```shell
stack-plan snapshot
```

```shell
stack-plan restore
```

A snapshot records everything a rebase or an extract can move, so one command can put it all back: the tip of the wip branch, of every stack branch and of each extracted copy that exists, the placement, stop and reword notes, the `stackplan.*` and `branch.*.stack*` config, and the plan file. Every rebase stack-plan starts takes one first, `apply`, `cut`, `sync` and `extract --from-copy` alike, and so does `prepare`. A rebase started with `sp apply` that goes wrong halfway can therefore always be undone, also after an agent has worked on it.

Each tip is kept as a ref, `refs/stackplan-snapshot/<stamp>/heads/<branch>`, with the notes beside it under `…/notes/`. The refs keep the old commits from being collected, and one branch can be put back by hand with `git branch -f <branch> refs/stackplan-snapshot/<stamp>/heads/<branch>`. What a ref cannot hold, the checked-out branch, the config and the plan, sits in a manifest at `.agent-context/active-work-context/snapshots/<stamp>.json`. The latest ten snapshots are kept, and each new one drops the oldest beyond that. `snapshot --list` shows them, and `snapshot --drop <stamp>...` removes them.

`restore` takes the latest snapshot, or the one whose stamp it is given. It resets the checked-out wip branch with `git reset --keep`, which refuses to overwrite uncommitted changes, so a refusal changes nothing. It then moves every other recorded branch back, recreating any that was deleted, and puts back the notes, the config and the plan file. A branch made since the snapshot is left in place, because it may hold work, and restore prints the `git branch -D` that deletes it. It refuses while a rebase is in progress, so run `git rebase --abort` first, and while another branch than the snapshot's wip is checked out.

`restore -n` changes nothing and compares instead. It lists each branch that moved, was deleted or was made since, and the `git diff --stat` between the snapshot's wip and the current one. An empty stat means the tip holds the same code as before, whatever happened to the commits below it. That is the check to read after a rework that should keep the code, such as splitting a commit or moving part of one to another branch.

### 10. Commands for pull requests and origin

```shell
stack-plan generate-commands
```

`generate-commands` (`gc`) writes `.agent-context/active-work-context/branchcommands.md`. Every `export` writes it too, from the same PR listing, so `gc` alone is for refreshing the file without replacing the plan. It reads the stack the way `export` does, from `--base` and the saved order, and asks `gh` for the open PRs. The file opens with a notepad link and a short `sp` cheatsheet, then shows the stack bottom first, with each PR's number and each `__` branch's copy and the copy's base.

Three sections follow: PR review, PR summary and Create PR. Each lists the main stack first, then its extracted copies under `### Extracted copies`. Each group has its own `--- PRs stop here ---` marker, because copies get their PRs out of step with the main stack. Copies with a PR come first in their group. A copy's PR base is the lower copy it sits on, or the base. Create PR leaves out every branch that has a PR already. A main-stack branch that sits on a `__` branch gets a note instead of a `pr-create` line, because its PR has to wait until the extracted chains merge. A copy not extracted yet shows only in the stack.

```shell
stack-plan push-commands
```

`push-commands` (`pc`) prints, bottom first, the command each stack branch and extracted copy needs to match origin. The commands are those that export's `# origin:` and `# mirror:` lines name, so step 2's "Getting back in sync" says what each one means. A branch that matches origin prints nothing. Neither does a branch whose push would only rerun CI, shown in the plan as `rebase not pushed`. A command several branches need, such as `stack-plan sync`, prints once, under a comment line for each of them. A command that is advice rather than something to run prints as a comment. Like export, it does not fetch.

### 11. Recover the stack on a fresh clone

```shell
git checkout <you>/wip
stack-plan recover
```

```shell
stack-plan recover --apply
```

`recover` recreates the local stack from a pushed wip branch and the open PRs on GitHub, as after a machine was reset. It changes nothing without `--apply`, and refuses to touch a branch that exists locally already.

It matches each PR's own commits, from its base on origin to its head, against wip's commits since `--base`. A commit matches by SHA, by `git patch-id`, or by `git patch-id` without context lines and the same subject. The main stack is built from the base up: each next branch is a PR on the branch below it whose commits start above that branch. A PR whose head shares SHAs with wip qualifies wherever its commits start. A PR that matches only by patch-id qualifies only right above the branch below it. Each main-stack branch goes on the wip commit holding its highest matched commit, and tracks its origin branch.

Every other PR whose commits match is an extracted copy. Its `__` branch goes on the wip commit holding the copy's highest matched commit. The copy itself goes at its head on origin and tracks it. `--apply` writes `stackplan.order` where it is unset.

wip's commits decide where each branch sits, not the PR heads on origin. A PR branch that was rebased locally but not pushed therefore comes back as the local stack had it, and export's `# origin:` lines show how each branch differs from origin. `recover` reports what it cannot bring back:

- Commits above the last recovered branch stay on wip, because a branch without a PR leaves no name on GitHub.
- Commits between two main-stack branches that no PR holds land in the upper branch.
- Notes, needs, waiting and unfinished flags and stops live only in the local repository.

A `__` branch at the very bottom of the stack, whose copy sits on the same base, cannot be told apart from a main-stack branch, and comes back as one.

Where origin holds a backup of the wip, `recover` says so, because step 12's `restore --origin` brings back everything, these limits included.

### 12. Back up the stack to origin

```shell
stack-plan backup
```

`backup` takes a snapshot, as step 9 describes, and pushes it to origin under `refs/stackplan-backup/<wip>/`: every branch tip, the notes, and the manifest as a commit holding `manifest.json`. Origin keeps one backup per wip branch. Each backup replaces the previous one, and drops the refs of branches deleted since. The default refspec fetches none of these refs, so they never show up in a clone, but anyone who can read the repository can fetch them, unpushed stack commits included.

On a fresh clone:

```shell
git checkout <you>/wip
stack-plan restore --origin
```

`restore --origin` fetches the backup of the checked-out wip and restores it the way `restore` restores a snapshot: every branch by name, the notes, the config and the plan. `-n` compares only.

It refuses where wip holds commits the backup lacks, because restoring resets wip to the backup's tip. `-f` restores anyway, and prints the `git reset --keep` that puts wip back where it was, with the restored stack below it. Run `stack-plan export` then to see how the stack sits under the newer wip.

## Where things live

- The plan: `.agent-context/active-work-context/stackplan.txt` in the repository it was exported from, plus `stackplan.txt.bak`. It is gitignored scratch.
- The snapshots: refs under `refs/stackplan-snapshot/`, and a manifest per snapshot in `.agent-context/active-work-context/snapshots/`.
- The backups: refs under `refs/stackplan-backup/<wip>/` on origin, and the copy the last `restore --origin` fetched under the same name locally.
- The rebase log: `stackplan-rebases.log` beside the plan, one `[yymmdd hhmm] <sha>` line per rebase `stack-plan apply` ran, newest first. Each SHA is the wip tip from before that rebase, the one to hand `git restore --source=` to go back.
- The notes: `refs/notes/target`, shared across worktrees. Notes stay local, because the default push refspec leaves `refs/notes/*` out. Only a backup carries them to origin.
- The stack order: `stackplan.order` and, while a branch waits to be created, `stackplan.new`, in the repository's git config. While a saved order waits for its rebase, `stackplan.built` holds the order the history still has.
- The stops: `branch.<name>.stackStop` in the repository's git config for a stop at a branch's end, and `refs/notes/stackplan-stop` for a stop after a commit.
- The adoptions: `branch.<name>.stackAdopt` in the repository's git config, until the `verify` after they are picked in.
- The rewords: files in `.agent-context/active-work-context/rewords/` until `save` reads them, then notes in `refs/notes/stackplan-reword` until the `verify` after they are applied.
- The order within a branch: rank notes in `refs/notes/stackplan-tip`, until the `verify` after they are applied.
- The PR commands: `branchcommands.md` beside the plan, rewritten by every `export` and `generate-commands`, with `notepad.md` beside it linking to `docs/notepad.md`.
- The script: [`scripts/stack-plan.mts`](../scripts/stack-plan.mts), with `scripts/stack-plan` linking to it.
