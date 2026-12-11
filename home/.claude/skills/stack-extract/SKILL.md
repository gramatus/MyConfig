---
name: stack-extract
description: Find the ready stack branches that could leave the stack as pull requests of their own, check that each still builds without the branches below it, then mark them as __ branches and extract them on the user's word. Typed only, because typing it approves the worktree operations, checks, renames and extract its scripts perform.
argument-hint: [<last-ready-branch>] | checks [<last-ready-branch>] | brief | mark | extract
disable-model-invocation: true
---

# Stack extract

Find out which branches in the stack can become `__` branches, the extract sources that `stack-plan extract` copies onto the base as pull requests of their own. `stack-plan extractable` answers that for the text: whether each branch's commits apply without the branches below it. This skill adds what the text cannot show: whether the code still builds there, and what the change uses from other branches. `/repos/MyConfig/docs/stack-plan.md` → "8. Extract branches that need not be stacked" describes the commands.

## The modes

| Invocation | Does |
| --- | --- |
| `/stack-extract [<last-ready-branch>]` | Steps 1 and 2 and the report, without step 3's build checks. Changes nothing in the stack but the waiting state: `extractable` flags every branch up to the cut as waiting, and keeps a reason for each that cannot leave |
| `/stack-extract checks [<last-ready-branch>]` | Steps 1 to 3 and the report. Changes nothing in the stack but that waiting state |
| `/stack-extract brief`, or the user's word after a report that proposes chain breaks | "Write the brief": writes the report's chain breaks into the restack brief for `/rebase-resolve` |
| `/stack-extract mark`, or the user's word after a report that proposes none | Step 4: renames the branches the report listed to their `__` names and exports the plan with them in place |
| `/stack-extract extract` | Step 5: creates or moves forward the extracted copies |

**Every branch up to and including `<last-ready-branch>` is ready for extraction, and nothing above it is.** The user runs this command only when that holds, so never ask about a single branch's readiness, and never offer a branch above the cut. Where the argument is missing, the cut is the top branch below the unfinished marker in `stackplan.txt`, leaving out `__` branches, which `candidates.mts` finds and prints as its `cut:` line. Where no such branch exists, it says so: ask for the argument then.

**Never mark or write the brief in the report's own turn.** The user reads the report first and decides. A report that proposes chain breaks leads to the brief, never to mark, because the moves change what each candidate holds: the user runs `/rebase-resolve`, then this command again. Between step 4 and step 5 the user runs `stack-plan preview`, `apply` and `verify` themselves where the `__` block has to move, and they create the pull requests themselves from `branchcommands.md`.

## What typing this command approves

**The user typing `/stack-extract` approves what this skill's scripts and the mode's `stack-plan` command do, and nothing else**: adding, cleaning, moving and removing one scratch worktree, linking the main checkout's `node_modules` into it, running `dotnet restore --locked-mode` in it through `worktree.mts goto`, saving results under `.agent-context/.tmp/stack-extract-results/`, the waiting flag `stack-plan extractable --upto` sets on each branch up to the cut and the dated reason it keeps for each waiting branch it tests, running the repository's own npm scripts inside that worktree, `stack-plan needs` as step 2 gives it, writing the restack brief in the brief mode, and, in the modes that name them, `stack-plan mark`, `stack-plan preview -n`, `stack-plan extract --apply`, and writing or deleting `stack-extract.md` notes as step 4 gives it. `stack-plan generate-commands` is the user's to run, never yours. Without `checks`, open no worktree and run no npm scripts. Run `stack-plan` as `node /home/torgst/scripts/stack-plan.mts <command>`. Never push, and never create a pull request.

- Run each script as `node <this skill's base directory>/scripts/<script> <arguments>`, with the absolute path printed when this skill loaded.
- **Never install dependencies yourself.** The one exception is the locked .NET restore that `worktree.mts goto` runs, and you never run `dotnet restore` directly. Where a `node_modules` lockfile differs from the main checkout's, results for that package may not match the commit: say so in the report, and do not install.
- Run checks only inside the worktree, never in the main checkout.

| Script | Does |
| --- | --- |
| `candidates.mts [<last-ready-branch>]` | Takes the top branch below the unfinished marker as the cut where none is given. Runs `stack-plan extractable --json --upto <last-ready-branch>`, which tests only the branches up to the cut, saves the result as `candidates.json`, and saves each candidate's own change as `<branch>.diff`, with `/` turned into `-` |
| `worktree.mts open` | Adds the worktree at `.agent-context/.tmp/stack-extract` and links every `node_modules` |
| `worktree.mts goto <ref>` | Discards what the last checks left, sparing the `node_modules` links, and checks out the ref detached. Then runs `dotnet restore <solution> --locked-mode` for each tracked `.slnx` or `.sln`, where a `packages.lock.json` is tracked |
| `worktree.mts close` | Removes the links, then the worktree |
| `checks.mts <script>... [--changed <script>...]` | Runs each npm script at the base, then at each candidate's replay commit, chains bottom first, and sorts each result. Scripts after `--changed` get the candidate's changed files. `<dir>#<script>` runs a script from that directory's `package.json` |

## 1. Find the candidates

Run `candidates.mts [<last-ready-branch>]` from the repository, with the wip branch checked out. It prints one block per candidate: the branch, its own change as a `<start>..<replay>` range, the path of the saved diff, and the diff's stat. A chain's members follow each other in the order they would be extracted as one stack, and each member's range starts at the replay commit of the copy it would sit on: the top of the line above its nearest need. `candidates.json` also gives what each member needs, and under `declared` which of those `stack-plan needs` recorded. A chain may open with `__` branches, each printed as a `---` line and flagged `marked` in `candidates.json`. They are not candidates: the last of them is the base the chain's first candidate stacks on.

It prints a line marked `!` for a chain that conflicts when moved down, which is not a candidate, and a line marked `✗` for each branch that cannot leave. Carry both into the report as they are. A last `not ready` line names the branches above the cut, which the report leaves out. Say in one line how many candidates there are, then go on without waiting.

**Name every branch by its name in anything the user reads.** The replay commits carry the placeholder message `stack-plan preview`, and they change on every run, because each takes the time it was made. So take every sha from the latest `candidates.json`, never from an earlier run.

## 2. Read each candidate for what it uses

The replay applied cleanly, but the change can still use something only a branch below it adds. For each candidate, read its saved diff, and list what the added lines use from outside the change:

- imports and the paths they name
- functions, types, constants and components
- config keys, environment variables, script names and CLI flags
- migrations, schema fields and fixtures
- relative links and the headings their anchors name, and log lines, guards or commands a document says exist

For each one, check that it exists at the replay sha: `git cat-file -e <sha>:<path>` for a file, and `git grep -n <name> <sha>` for a name. **Something missing at the replay sha that exists on the wip branch is a dependency the text did not show.** Find where it comes from with `git log --format='%h %s' -S<name> origin/main..<wip>`, then find which candidate's saved diff adds it. `git branch --contains <commit>` also lists every branch stacked above that one, so it does not settle the branch alone.

**Then decide which kind each dependency is, because only build dependencies shape the stack.**

- A **soft dependency** is one the candidate builds without: a relative link or the heading its anchor names, a log line, guard or command a document says exists, a config key, an environment variable, a script name or a CLI flag. **It never changes the stack.** Run no `stack-plan needs` for it, and never hold the candidate back for it. The candidate leaves as its own pull request on the base, and step 4 writes a merge-after note for its pull request body. The rows below for its own chain still apply to it, and so does the row for a branch above the cut, because that branch has no pull request to merge first.
- A **build dependency** is everything else, such as an import, a function, a type, a component, a migration or a fixture. The table below sorts it.

Step 3 corrects a wrong call. A candidate whose checks fail on something a soft dependency adds had a build dependency after all, and the table sorts it. Without `checks` nothing corrects it, so a wrong call shows up as a CI failure on the extracted pull request.

Sort each build dependency by where it points, because that decides what the report does with it:

| Points at | Report it as |
| --- | --- |
| A member below it in its own chain | Nothing. The chain carries it |
| A member above it in its own chain | A finding that heals once the chain merges. It holds nothing back |
| A branch above the cut | A finding. The document is ahead of the code until that branch merges, and it holds nothing back |
| A member of another chain, below it in the stack | **The candidate joins that chain.** Run `stack-plan needs <candidate> <member>`, then run step 1 again, so the chains, ranges and checks all come from the joined chain. Each change stays the same text, so this step's findings still hold |
| A `__` branch | **The candidate stacks on it.** Run `stack-plan needs <candidate> <__branch>`, then run step 1 again. The chain then opens with the whole `__` chain that branch sits in, and the candidate's pull request goes on the top of the line of copies above that branch |
| A branch with a PR | **The candidate can stack on it once it is marked.** Give `stack-plan mark` with that branch and every PR branch below it under answer 2, as what the candidate waits for. Once the user has run it, step 1 again finds the candidate on the `__` branch. A `✗` line whose reason ends in such a `mark` line is the same case, found by the text |
| A member of another chain, above it in the stack | **Hold the candidate back**, with every member above it in its chain. A pull request has one base, and the needed branch would have to sit below it. It can leave once the other chain has merged |

**Then look for a chain break on each dependency of the last and the fourth rows**: one that holds a candidate back, or that makes it join another chain. A break names the smallest piece of code that could move so the dependency disappears, such as a helper, a type, a constant or a config key, and the hunks that hold it, from `git show`. It moves to one of two places:

- **Into the candidate**, where the piece's current branch sits above the candidate. That branch then uses the piece from below, so the candidate stops waiting for it.
- **Into a new branch at the bottom**, where the branch holding the piece sits below the candidate and uses the piece itself. Both then stack on a branch that holds only the piece, which can leave first as a small pull request. Name the branch the way the stack names its branches.

**A piece qualifies only where it stands alone at its new place.** Check what it uses as for any candidate, at the commit below where it would land. **Never take a piece out of a PR branch**, an `__` branch whose extracted copy has an open pull request included, because its reviewer would review the branch again. Where a break takes a declared need with it, the break gives the `stack-plan needs <candidate> --clear <needs to keep>` line that forgets the need once the move has run. A dependency with no qualifying piece stays as the table sorts it.

## 3. Check that each candidate builds

**Run this step only in `checks` mode.** Otherwise go from step 2 straight to the report.

1. Work out the checks from the repository's CI definitions and `package.json` scripts. Keep typecheck and lint. Leave tests out unless the user asked for them, and list them under "Not covered".
   - **Where a script only chains others with `&&`, name its parts instead.** The chain stops at its first failing step, so an error the base already has in that step hides every step after it. `checks.mts` warns about a chain it is given, and names the parts.
   - **Check a package that has its own scripts and that the root scripts skip, such as one with its own lockfile and lint config.** Name its scripts as `<dir>#<script>`, as in `dev-harness#tsc`. `checks.mts` runs them in that directory, and passes only the changed files under it, relative to it.
   - **Lint only the files each candidate changes, through an npm script that takes paths.** A lint of the whole tree at every commit can use up the machine's memory. For ESLint 9 the script needs `--no-warn-ignored` beside `--max-warnings 0`, because it warns about every ignored path it is given, such as a Markdown file. **Where the repository has no such script, stop and ask the user before running any check.** They may want to add one.
   - **Leave out every check that writes into `node_modules`, and list it under "Not covered".** The worktree's `node_modules` are links to the main checkout's installs, so such a check overwrites them, or fails with `EACCES`. Backstage's build is one: `backstage-cli repo build` writes generated files into `packages/app/node_modules`.
2. Read the repository's testing guide, such as `agent-project/testing-ops.md`, for failures it says happen in a worktree. Report those as known, never as red.
3. Run `worktree.mts open`, then `checks.mts` with the npm script names, then `worktree.mts close`. Run `close` also when you stop early. Name the scripts that take paths after `--changed`, as in `checks.mts tsc format:check --changed lint:changed`. `checks.mts` gives each of them the files the candidate's own change adds or modifies, and skips them at the base.

**Report each result as it lands, because a run can take an hour and shows the user nothing until it ends.** Start `checks.mts` with `run_in_background`, its output sent to `.agent-context/.tmp/stack-extract-results/checks-progress.txt` with `> <file> 2>&1`. Then watch that file with the Monitor tool, `tail -n +1 -F <file>` and `timeout_ms` at its 30-minute cap. For each line that arrives, tell the user in one sentence which branch and script finished, its verdict, and progress as branches done out of the candidate count, such as "branch 5 of 17". Leave out the `baseline` lines from the count, and report them as the base's result. Leave out the `(marked)` lines too. They check a `__` branch only so that its errors count as inherited for the candidate above it. When the monitor expires before the run ends, re-arm it with `tail -n 0 -F <file>`, so lines already reported do not come again. Never re-arm by starting `checks.mts` again. Once the background run's completion notice arrives, stop the monitor with TaskStop.

`checks.mts` prints one line per commit and script, saves it to `checks/summary.txt`, and saves each script's output beside it. It compares error lines, leaving out line and column, and each line carries one verdict:

| Verdict | Means |
| --- | --- |
| `pass` | The script exits 0 |
| `skipped` | A script after `--changed` at the base, or at a candidate that changes no file it would get, such as one that only deletes files or changes nothing under the script's directory |
| `absent` | The script does not exist at that commit, so the check starts on a later branch. Not red |
| `inherited` | Every error line also appears at the base or at the member it would sit on. Not this candidate's |
| `setup gap` | Every new error is in a file that imports a path git ignores or a package missing from the linked `node_modules`. A fresh worktree lacks those, so list it under "Not covered", never as red |
| `fails` | An error of its own, and the line names the first one |

**Read the output behind every `fails` before reporting it.** The comparison only sees lines containing the word "error", so a tool that reports its errors otherwise shows as `fails` with `no error line found`. An ESLint run whose only problems are "File ignored" warnings is clean: the base's lint script may lack `--no-warn-ignored` where a candidate adds it. A lockfile warning closes the summary, naming the commits it applies to.

**A `goto failed` line means no script ran at that commit, so its build is unchecked.** Read the `.goto.txt` file it names. Where `dotnet restore` reports that a lockfile is out of date, the candidate's own `packages.lock.json` does not match its project files, so report it as a red build. Where it could not reach a package feed, stop and tell the user. Where the base's `goto` failed, stop too, because nothing can then be compared with the base.

## The report

The report answers three questions, in this order, in its header:

1. **Which chains can be posted now**, each as its members in order. A stand-alone branch is a chain of one. A chain that opens with `__` branches is posted on the extracted copy of the last of them, so name that copy as its base. A chain whose build fails or that step 2 holds back is not among them. A candidate with soft dependencies only is a chain of its own, and the line also names the branches it must merge after.
2. **Which candidates wait, and for what**: each one held back for depending on a chain above it, with the chain it waits for, and each red build with its first error line. Without `checks` there are no builds to report.
3. **What happens next**: where the report proposes chain breaks, that the user's word or `/stack-extract brief` writes them into the restack brief, then `/rebase-resolve` carries them out and this command runs again. Otherwise the `stack-plan mark` line below, and that the user's word or `/stack-extract mark` runs it.

**Every command the user is to type goes in its own fenced code block**, never inline in a sentence, so the client shows a copy button. That covers `/stack-extract mark`, `/stack-extract extract`, the `stack-plan` lines of step 4 and the `stack-plan generate-commands` line of step 5.

- **Body:** one numbered item per chain, giving each step 2 finding with the branch it points at, its kind, and how the table above sorted it. Name each need `candidates.json` lists under `declared`, with what it rests on, because the text does not show it and the user did not watch it being declared. A declared need that rests only on soft dependencies stacks a branch that step 2 would leave on its own, so say so, and give the `stack-plan needs <candidate> --clear <needs to keep>` line that forgets it. A clean chain gets one line.
- **Chain breaks:** one item per break, numbered `B1`, `B2` and so on, naming the piece, the commit and branch it sits in now, where it moves, and which candidate it frees from waiting or from joining.
- **The mark line:** `stack-plan mark` followed by every branch of the chains in answer 1, in stack order, leaving out the `__` branches. Step 4 runs exactly this line.
- **Not covered:** without `checks`, first the line "Build checks not run (no `checks`)". Then skipped checks, setup gaps, known worktree failures, lockfile warnings, and anything step 2 could not settle.

## Write the brief

Run only on the user's word after a report that proposes chain breaks, or on `/stack-extract brief`. Take the breaks from the latest report in this conversation. Where there is none, say so and ask for `/stack-extract <last-ready-branch>` first.

1. **Look for a live brief** at `.agent-context/active-work-context/restack-brief.md`. A brief whose last line does not start `Done:` belongs to an unfinished `/rebase-resolve` run, so stop and ask the user before going on.
2. Write one `move:` entry per commit a break takes a piece from, in the format [rebase-resolve](../rebase-resolve/SKILL.md) → "The restack brief" defines, overwriting a finished brief. Where the piece is part of its commit, the piece is the first part, with its own message, and the rest of the commit follows as a second part under the commit's message. The `to:` line names the candidate or the new branch.
3. Reply with the entries in a line each, and the user's next step: `/rebase-resolve`, then `/stack-extract <last-ready-branch>` again, because the moves change every candidate's own change.

## 4. Mark

Run only on the user's word after a report that proposes no chain breaks, or on `/stack-extract mark`. Take the mark line from the latest report in this conversation. Where there is none, say so and ask for `/stack-extract <last-ready-branch>` first.

1. Run `stack-plan mark <branches> -n` and compare its renames with the mark line. Stop where they differ.
2. Run `stack-plan mark <branches>`. It renames each branch to `__<name>`, moves the notes of waiting commits placed in it, rewrites the saved order with the `__` block directly above the PR branches, and exports the plan. The plan the user had is in `stackplan.txt.bak`.
3. Run `stack-plan preview -n`, which writes no notes, to learn whether the `__` block has to move. Where the marked branches already sat at the bottom of the stack in chain order, it ends with `nothing to move`.
4. Write the merge-after notes. For each marked branch, run `node .claude/skills/pr-summary/scripts/notes-path.mts <branch>` with the branch's name without `__`, which is its extracted copy's name and so its pull request's head branch. Where the report gave the branch soft dependencies, write `stack-extract.md` in the folder it prints, one bullet per needed branch: ``Merge after `<needed branch without __>`: <what this branch uses from it>``. Where it gave none, delete any `stack-extract.md` an earlier run left there. Where the script is missing, the repository has no `/pr-summary`, so give the notes in the reply instead.
5. Reply with the renames, the notes written, and the user's next step. Where nothing moves, that is `/stack-extract extract`, because `apply` and `verify` have nothing to do. Otherwise it is `stack-plan preview`, then `stack-plan apply` and `stack-plan verify`, then `/stack-extract extract`.

## 5. Extract

Run only on `/stack-extract extract`, after the user has applied the plan.

1. Run `stack-plan extract`. Where it reports a finding, stop and report it, with the line it printed. Never pass `-f`.
2. Run `stack-plan extract --apply`.
3. Reply with each extracted copy and its base, and the fenced `stack-plan generate-commands` line for the user to run. It writes `.agent-context/active-work-context/branchcommands.md`. Each section there lists the extracted copies under `### Extracted copies`, with the base the chain needs, and `pr-create` pushes the copy.

The skill is finished there. The user checks the bases themselves, so do not read `branchcommands.md` afterwards.
