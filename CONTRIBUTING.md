# Contributing

Thank you for helping. Open an [issue](https://github.com/albertocanojaen/forge/issues) before a larger change, so that nobody works for nothing. Report a security problem [in private](SECURITY.md), and not in an issue.

## Set up

You need Node 24, pnpm and Git.

```sh
pnpm install
pnpm test src/core/criteria.test.ts   # one file, while you work
pnpm check                            # types, lint and all tests
pnpm exec playwright install --with-deps --only-shell chromium   # once, for the next one
pnpm test:ui                          # the page of forge ui, in a real browser
```

No test needs a key or costs money. Those with a real agent are skipped.

## Change something

1. Make a branch from `develop`.
2. Write a test for what changes. When an issue has criteria, put the id in the name of the test, such as `AC2 rejects an actor without write access`.
3. Follow [AGENTS.md](AGENTS.md). Its rules for code, size and security count for people too.
4. Run `pnpm check`, and open a pull request to `develop`. Say what changed and how each criterion is proven.

One pull request does one thing, in fewer than about 400 changed lines. A new package needs a reason.

A person reads and merges each pull request. "Squash" goes into `develop`, and a merge commit into `main`.

Your contribution gets the license of this repo, [Apache-2.0](LICENSE).

## Make a release

Forge is not on npm yet. To make a GitHub pre-release with the package:

1. Set `version` in `package.json`, for example `0.1.0-alpha.1`, and merge that to `main`.
2. Push a tag with the same version: `git fetch origin && git tag v0.1.0-alpha.1 origin/main && git push origin v0.1.0-alpha.1`

The pre-release shows the command that installs it.
