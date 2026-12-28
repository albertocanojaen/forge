# Run the MVP

Instructions for the agent that coordinates the work. You choose the next issue, hand it to a fresh agent, check the result and move the card. The state is on GitHub, not in this chat, so any new session can continue from here.

**Merge policy: auto**

- `ask`: a person merges every PR.
- `auto`: you may merge a PR when its checks pass and the review found nothing that blocks it. PRs for issues labelled `security` still need a person.

Only the maintainer changes this line.

## Lifecycle

| Column | Means | Move it here when |
| --- | --- | --- |
| Todo | Not started | The issue is created |
| In Progress | Someone works on it | Before the first change |
| In Review | Ready to be judged | The PR is open and its checks pass |
| Done | Finished | The PR is merged and the issue is closed |
| Blocked | A person must act | You need a decision, a secret or a setting, or two attempts failed. First comment on the issue what you need. The maintainer answers and moves it back to Todo |

Move cards with `node scripts/board.mjs move N "COLUMN"`. Everything else can use the GitHub CLI or your GitHub MCP server.

## Loop

1. **Choose.** Run `node scripts/board.mjs next`. With `CONTINUE`, look at the issue's branch and PR and go on from the right step. With `NEXT`, take that issue. Never work on two at once.
2. **Start.** Move the card to In Progress.
3. **Build.** Give the issue to a new subagent with only this: the issue number, "Follow AGENTS.md", and "Answer in at most 5 lines: PR number, how each criterion is proven, doubts." Its plan comes to you; ask the maintainer only if a question blocks the work. If you have no subagents, do it yourself.
4. **Check.** Wait for CI. When it passes, move the card to In Review.
5. **Review.** Give prompt 3 from `planning/KICKOFF.md` to another new subagent that did not write the code. For `security` issues, also tell the maintainer to run it in the other tool (Codex or Claude Code).
6. **Fix.** Send blocking findings back once. If a second round still fails, comment on the issue and move the card to Blocked.
7. **Merge** by the policy above. With `ask`, give the PR link and one line on what to look at, then wait.
8. **Close.** Check that the issue is closed, move the card to Done, update the main branch, and go back to step 1.

## Two agents at the same time

From M4 on, each story has the label of one track, so that Codex and Claude Code can work next to each other.

| Track | Decides | Start with |
| --- | --- | --- |
| `track:execution` | Where a story runs | `node scripts/board.mjs next --track execution` |
| `track:intelligence` | Which model does it, and if it was worth it | `node scripts/board.mjs next --track intelligence` |

- One agent per track, in its own `git worktree`. Inside a track, still one story at a time.
- Move the card before the first change. A card in In Progress belongs to the agent that moved it.
- "Blocked by" also names stories of the other track. Do not work around it; take the next story.
- The other agent reviews the stories labelled `security`.
- `src/core/run-record.ts` belongs to both. Say on the issue of the other track when you change its format.

## Stop and ask

- The next issue belongs to a later milestone than the last one. First try what the finished milestone promises, by running it. Report the result in 5 lines and propose changes to the next issues.
- `next` says that something waits for a person and no other issue is ready.
- A step costs money outside this session, such as a real agent run in CI. Say how often and roughly how much, and ask once per milestone.
- An acceptance criterion is wrong or cannot be met. Propose new words; never change it yourself.

## New issues

When you find work outside the current issue, create one issue in the format of `.github/ISSUE_TEMPLATE/story.md`, with the label `agent`, the milestone "M8 Scale and teams" and `--project "Forge"`. The maintainer decides if it moves to an earlier one. If the MVP cannot work without it, stop and ask.

## Never

- Ask for, read or store the value of a key. The maintainer adds secrets.
- Change repo settings, rulesets or permissions, or push to the main branch.
- Force-push, or delete a branch that has unmerged work.
- Weaken, skip or delete a test to make checks pass.
- Read `planning/BACKLOG.md`: the issues replaced it.

## The MVP is finished when

`next` prints `FINISHED`. The last issue is Gate A, which a person decides with five real PRs.
