---
name: stack-review
description: Organize the untagged wip commits into a proposed stack plan, then review the stack as the pull requests a reviewer will meet - one topic each, standing alone, in an order that reads - and write a restack brief for the splits and moves it finds. Typed only, because typing it approves the plan export and the files it writes.
argument-hint: '[organize | review] [<from> [<to>]]'
disable-model-invocation: true
---

# Stack review

ARGUMENTS: $ARGUMENTS

When the `ARGUMENTS:` line is not expanded, use the user's invocation text. An optional first word picks the mode. Any other arguments name the review's range as `<from> [<to>]`, two branches from the stack. With none, the range is the whole stack.

| Invocation | Does |
| --- | --- |
| `/stack-review` | Organize, then review the stack as the organized plan will build it |
| `/stack-review organize` | Organize only |
| `/stack-review review [<from> [<to>]]` | Review the branches as they stand |

Organize places the commits waiting untagged on wip into the stack's plan. Review judges whether the stack is a set of branches that makes sense, which CI cannot answer. `/stack-check` answers the CI question, so run this one first: a stack whose shape is about to change is not worth testing. `/repos/MyConfig/docs/stack-plan.md` describes the stack, the plan file and its saved order.

**Name every branch by its name, and every commit by its subject, in anything the user reads.** A sha may follow as a second handle, never stand alone.

## What typing this command approves

**The user typing `/stack-review` approves `stack-plan export`, `stack-plan save -n`, `stack-plan preview -n`, `stack-plan needs <branch> <needed>...` for a need the review finds, organize's edit of `stackplan.txt` and writing the restack brief, and nothing else.** Run `stack-plan` as `node /home/torgst/scripts/stack-plan.mts <command>`. Run no mutating git verb and no other `stack-plan` command, and write no notes. Saving, a `preview` without `-n` and applying the plan stay the user's, and the brief is carried out by `/rebase-resolve`, which only the user can type.

## PR branches and TMP commits

**A PR branch is one with an open pull request.** An `__` branch counts as one when its extracted copy, its name without `__`, has an open pull request, and not otherwise.

**No commit moves out of a PR branch, and no commit on it is split**, because its reviewer would review it again. A finding there is reported with a fix that leaves the branch as it is, or with none.

**A small commit that belongs on a PR branch is a suggestion, never a placement or a brief entry.** Only the user knows whether the branch is about to be reviewed, which keeps it as it is, or will not be reviewed soon, which makes a small addition right. Organize and review place such a commit as if the PR branch were not there, and the report suggests the plan line that would put it on the PR branch. A large commit, or one that changes what the branch's summary says, goes where it is placed with no suggestion.

**A commit whose subject starts with `TMP` stays at the tip of wip, and neither mode considers it.** Organize places it in the wip section, between the last `update-ref` line and the untagged marker. Review leaves it out of every check. A TMP commit found on a stack branch is a placement finding whose move goes to wip.

## Read the stack

1. Read the order and the base as [commit-placement.md](../../guides/commit-placement.md) → "Reading the stack" says. The wip branch on top is out of scope.
2. Mark the PR branches, from `gh pr list --state open --json number,headRefName,baseRefName`. Where `gh` fails, say so once, and treat every branch as a PR branch for the run.
3. For each branch, bottom first, read its commits with `git log --stat --format='%h %s%n%b' <branch below>..<branch>`. Read a commit's diff with `git show <sha>` where its subject and files leave its purpose unclear.
4. **Write each branch's summary: the one-line title its pull request would carry.** Every placement and check below measures the branch against that line.

## Organize

1. **Look for a live brief** at `.agent-context/active-work-context/restack-brief.md`. A brief whose last line does not start `Done:` belongs to an unfinished `/rebase-resolve` run, so stop and ask the user before going on.
2. Run `stack-plan export`. It copies the user's `stackplan.txt` to `stackplan.txt.bak`, which is what makes the edit below safe.
3. **Place each pick below the untagged marker.** Read its commit as step 3 of "Read the stack" does, apply [commit-placement.md](../../guides/commit-placement.md), and move its line above the `update-ref` of the branch whose summary it fits. Leave the commits already placed where they are: a wrong placement among them is a review finding.
4. **Never place a commit in a PR branch.** A commit on a PR branch's topic goes to the lowest other branch on that topic, or to a new one. Where it is small, the report suggests the PR branch, per "PR branches and TMP commits".
5. **Group commits that fit no branch into new branches**, one per topic, each as a new `update-ref refs/heads/<name>` line right above the unfinished marker. They then sit below the unfinished branches, or at the top of the stack where none is unfinished. Name the branch the way the stack names its branches. Order the new branches so each one stands alone with only the branches below it.
6. **A commit whose hunks serve two topics stays a single pick at the branch of its larger part.** Review's two-topics check writes the split.
7. **Leave a commit untagged where its topic stays unclear** after reading its diff, and list it in the report.
8. Run `stack-plan save -n`. Where it refuses the file, fix the line it names and run it again.
9. **Run `stack-plan preview -n`**, which replays the file's placements in memory and writes nothing. Where it predicts a conflict at a placement organize made, try another branch that fits the commit's topic before reporting the conflict.

## Review

In the default run, review the stack as the organized plan will build it: each branch's commits are the ones it holds plus the picks organize placed above its `update-ref`. With `review`, review the branches as they stand. Run each check on every branch in the range, and read the branches outside the range only for comparison.

1. **Cohesion.** A summary that needs "and" to cover the branch is two topics. Name the commits behind each topic.
2. **Placement.** Apply [commit-placement.md](../../guides/commit-placement.md) to every commit, not just the ones the last plan moved.
3. **Two topics in one commit.** A commit whose hunks serve two branches' topics is a split. Name each part's files or hunks and the branch it belongs on.
4. **Split concepts.** A concept may start on one branch and finish on a higher one. Look for a commit on a higher branch that completes code a lower branch's commit created, on the lower branch's topic. The lower branch then ships its summary half done. Report it where the lower branch's summary would be false without the higher commit.
5. **Standing alone.** Each branch has to make sense with only itself and the branches below it. Look for a name the branch uses that only a higher branch adds: a symbol, a file, a link target, a skill, a command or a config key. `git log -S'<name>' --format='%h %s' <base>..<top>` finds the commit that adds it. `git cat-file -e <branch>:<path>` checks a link target. The build catches a missing symbol, never a dangling link in prose, so check both.
6. **Needs that one piece of code holds up.** A branch needs another where `stack-plan needs <branch>` records it, or where its pull request stacks on another one's. Where a need rests on one small piece of code, such as a helper, a type or a config key, name the piece and the branch it could move to, the dependent one or a new branch at the bottom, so the need goes away. Put needs pointing in several directions first, because one move can free several branches. Prefer a move that removes a stacked pull request over one that only removes a merge-after note.
7. **Churn.** A higher branch may rewrite or revert what a lower one added. For each file a branch adds or changes, `git log --format='%h %s' <branch>..<top> -- <file>` lists the later commits on it. Read those that remove lines the branch added. Report where a large part of the branch's change never ships, because its reviewer reviews code a later branch replaces.
8. **Grain.** A branch whose topics have nothing to do with each other may need a split. A branch whose summary is a part of its neighbour's may need a merge. Report a grain finding only with a concrete split or merge.

### Accepted findings

**Leave out a finding that an `accept` line covers.** An `accept <check>: <reason>` line right above a branch's `update-ref` in `stackplan.txt` records a finding the user keeps on purpose, as `/repos/MyConfig/docs/stack-plan.md` → "Accepted review findings" describes. The line covers a finding on that branch under the same check, where its reason still describes what the finding names. A finding that has grown past the reason, such as a new commit the reason does not cover, is reported, with the `accept` line quoted. Read the lines from the plan file, which after export holds the saved ones and any the user added since. Write no `accept` line yourself: the user writes them.

## The restack brief

**Write each split and each commit move into the brief**, in the format [rebase-resolve](../rebase-resolve/SKILL.md) → "The restack brief" defines, overwriting a finished one. A move of a whole commit takes a `move:` entry whose one part is the commit. A move of a TMP commit off a stack branch names wip in its `to:` line. No entry touches a PR branch.

**Record a need the standing-alone check finds** with `stack-plan needs <branch> <needed>...` where the stack order already covers it, so a later `extract` keeps the two together. `needs` refuses a branch that exists only in the plan, so for one of those, report the command to run after the rebase.

**Branch-level findings stay in the report**: a reorder, a branch merged or split, and a need to drop with `stack-plan needs <branch> --clear <needs to keep>`. Give each as the plan-file line to move or the command to run, per the guide's step 2.

Where there are no entries, write no brief.

## The report

**The report shows only what needs the user, and says each thing once.** A branch with nothing to report gets no line, a commit placed without doubt is counted rather than named, and the ask section points at a finding by its handle rather than restating it. Leave out any section that would be empty.

- **Header:** whether the stack holds together, what `preview -n` predicted, how many findings and suggestions there are, and what the user does next. After organize, that is `sp preview` to look at the plan. With a brief, it is `/rebase-resolve`, which applies the saved plan and carries out the brief in one run.
- **Placements:** where organize ran, one table with a row per branch that got commits, bottom first. Its columns are the branch, whether it is new, its summary and how many commits it got. Name a commit by subject only where its placement was a close call, in a line under the table. The commits left untagged follow, each with why.
- **Deviations:** each place where organize departed from this skill's rules, such as a new branch placed off the unfinished marker or a commit put on a second-choice branch to avoid a conflict. One line each, saying what the rule asked, what organize did instead and why.
- **Findings:** one item per finding, numbered `F1`, `F2` and so on, bottom branch first. Each opens with the branch and the check, then names the commits by subject and the move: a brief entry, or for a branch-level finding the plan line or command. Where a move has a cost, such as a conflict it would likely bring, say so. Close each with the `accept` line that would keep it as it is, in a code span, so the user can paste it above the branch's `update-ref` if the finding is deliberate.
- **PR suggestions:** one item per PR branch with small commits suggested for it, opening with the branch and its pull request number. Give the plan lines to move as a fenced block, ending with the `update-ref` line they go above, so the user can paste it. One sentence says why the commits fit that branch.
- **Clean branches:** one closing line counting the branches in the range with no finding and no suggestion, such as "No findings on the other 30 branches." No line per branch and no summaries. Where `accept` lines left findings out, the same line counts them, such as "2 accepted findings left out."
- **Unclear:** what the review could not decide, such as a commit whose topic its subject and diff leave open.
