# Prompts to work with

Paste these into Claude Code or Codex, opened in the repo folder on your computer.

## 1. Set up everything and build the MVP

Paste it once. Change the path if the zip is somewhere else.

```text
Set up this repo from the starter kit and then build the MVP with me.
Kit: ~/Downloads/forge-starter-v2.zip
Merge policy: ask

PART 1: PREPARE
1. Check that this folder is a Git repo with a GitHub remote and a clean
   working tree, and that `gh auth status` works. If something is missing, give
   me the exact commands and wait.
2. Unzip the kit into a temporary folder and copy its contents here, hidden
   folders included. Keep the existing LICENSE and .gitignore. If an older
   version of the kit is here, update it, but show me any file I had changed.
3. Set the merge policy above in planning/RUN.md.
4. Run `node scripts/plan.mjs --repo OWNER/REPO --dry-run`, with OWNER/REPO from
   the Git remote. Show me the plan, then STOP and wait for my yes.
5. After my yes, commit as "docs: add starter kit and MVP plan", push, and run
   the same script without --dry-run. It creates the labels, milestones,
   issues and board, and skips what exists.
6. Give me the board link and a short checklist of what only I can do from the
   issue "Prepare the repo settings and the model key". Never ask me to paste
   a key here.

PART 2: BUILD
7. Follow planning/RUN.md: take one issue at a time, move its card through
   the board, use a fresh subagent for each issue, and stop only where that
   file says so.
8. Keep messages to me under 5 lines. Do not write summaries or extra
   documents.
```

To continue later, in a new session:

```text
Follow planning/RUN.md. Continue from what the board says.
```

## 2. One issue, without the coordinator

Use this instead of prompt 1 when you want to steer each issue yourself. Start a new session each time.

```text
Work on issue #N. Read it with the GitHub MCP server or `gh issue view N`.
Follow AGENTS.md. First check that the issues under "Blocked by" are closed.
Reply with a plan of at most 10 lines and any question that blocks you, then
wait for my OK. After that implement it on a new branch, run `pnpm check`, and
open a PR that closes the issue.
Move the card with `node scripts/board.mjs move N "COLUMN"`: In Progress when
you start, In Review when the PR's checks pass, Done after the merge.
```

## 3. Review by the other agent

Use it for issues with the label `security`, in the agent that did not write the code.

```text
Review PR #N against the acceptance criteria of the issue it closes and the
security rules in AGENTS.md. Do not change any code. For each criterion say
met or not met, with the file and line or the test that shows it. Then list
only problems that would make you block the merge, most serious first. If
there are none, say so in one line.
```

## 4. End of a milestone

```text
Milestone NAME is finished. Try what its description promises, by running it,
and tell me what happened. Then read the open issues of the next milestone
only. Tell me which ones are now wrong, unnecessary or too large, and propose
the exact changes. Change nothing until I say yes.
```
