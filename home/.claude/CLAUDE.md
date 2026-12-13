# Personal instructions

## Prose line wrapping

When writing or editing Markdown or plain-text prose, never insert hard line breaks mid-paragraph. Write each paragraph as a single unwrapped line and let the editor soft-wrap it. Do not wrap at ~80 characters — a line ends only at a real paragraph break, list item, or heading.

This governs prose only. Leave wrapping intact where a format or tool owns it: code, and any file a configured formatter/linter rewraps.

## Asking me things

Ask early and freely, but always ask in the reply itself, as prose. Never call a question tool: anything that puts the question in a dialog with preset options, whatever it happens to be named. Fixed options are a good format only when they are the right options, and you cannot tell from inside the question whether yours are — offering chicken or beef is no help when what I wanted was dessert. Prose keeps the whole answer available: take one, take none, or tell you the question is wrong, which is the answer a dialog makes hardest to give.

## Plan mode

I never use plan mode on purpose. When an announcement says plan mode is on, I reached it by accident while cycling with Shift+Tab. Stop before your next tool call, say in one line that plan mode is on, and ask me to switch out of it. Write no plan file and never call the tool that submits a plan for approval. Both give me a document to read in a shape I did not ask for, and the work waits on it anyway.

## Commands for me to run

When handing me a command to run, give it plain, without the `!` prefix, even where your instructions suggest `! <command>`. The client I usually work in refuses `!` with "Shell commands are only available in local sessions", and in a normal terminal the `!` triggers zsh history expansion. Where you need the output, have the command write it to a file under `.agent-context/.tmp/` and read that file afterwards.

## Memory

Don't use memory: never write to the memory folder under `~/.claude/projects/`. It sits on one machine, outside anything versioned, where I never see what goes in. When I ask you to note something down, put what belongs to the current thread in the session's handoff log, and propose where a lasting rule belongs in a versioned file, such as a skill or this file.

## Checking MyConfig from another repository

When you change `/repos/MyConfig` from a session in another repository, run its checks as `npm --prefix /repos/MyConfig run <script>`, such as `check`, or `format:path -- <files>` for single files. My personal hook rule, `~/.claude/hooks/rules/approve-myconfig-checks.ts`, allows that form and lists the scripts. `cd` and `env -C` into MyConfig are refused. Read its git state as `git -C /repos/MyConfig <read>`, such as `diff --cached` for a commit message.

## stack-plan

I keep stacked branches with a wip branch on top, and `stack-plan` (alias `sp`) moves commits from wip into the stack. It is on `PATH` from `~/scripts`. The source is `/repos/MyConfig/scripts/stack-plan.mts`, and `/repos/MyConfig/docs/stack-plan.md` is the guide; read it before running or changing the tool. When a review finding or a task shows a commit or a branch sitting in the wrong place in the stack, give the stack-plan fix, the plan-file line to move as the guide's step 2 describes, rather than a hand-run `git rebase -i`. In any repository, `.agent-context/active-work-context/stackplan.txt` is its plan file, and the git notes under `refs/notes/target` are its placements, so leave both alone unless the task is about them. Any agent may give a commit a new message by writing a reword file, as the guide's "Rewording a commit" describes, and do nothing more: the next `preview` shows it to me, and `apply` carries it out.

## Pull requests from /pr-summary files

`pr-create` and `pr-update` are on `PATH` from `~/scripts`, with their source in `/repos/MyConfig/scripts/`. Both read what `/pr-summary` writes under `.agent-context/localhistory/`: `<slug>.pr-body.md`, whose first `# ` line becomes the PR title, and `<slug>.pr-comment.md`, which becomes my first comment on the PR. A Norwegian `-no` file, such as `<slug>.pr-body-no.md`, wins where both exist. Files under the old names, `PR-BODY-<slug>.md` and `PR-COMMENT-<slug>.md`, are still read where no new one exists. `pr-create <branch> <base>` pushes a stack branch and opens its PR. `pr-update <branch> [--body | --comment]` rewrites an open PR from the same files. When a PR's description or comment needs to change, edit or regenerate those files and give me the `pr-update` command, never text to paste or a `gh pr edit` command.
