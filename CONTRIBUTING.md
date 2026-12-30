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

The public pages are in `site/`. `node scripts/site.mjs` builds them into `site-dist/` and finds broken links. They go online from `main`. When a screen of the Studio changes, take its picture in `site/img/` again, in both themes and only with sample data.

## Change something

1. Make a branch from `develop`.
2. Write a test for what changes. When an issue has criteria, put the id in the name of the test, such as `AC2 rejects an actor without write access`.
3. Follow [AGENTS.md](AGENTS.md). Its rules for code, size and security count for people too.
4. Run `pnpm check`, and open a pull request to `develop`. Say what changed and how each criterion is proven.

One pull request does one thing, in fewer than about 400 changed lines. A new package needs a reason.

A person reads and merges each pull request. "Squash" goes into `develop`, and a merge commit into `main`.

Your contribution gets the license of this repo, [Apache-2.0](LICENSE).

## Make a release

For the maintainer. What people get is on GitHub and on npm, as `@albertocanojaen/forge`.

1. In `CHANGELOG.md`, change "Next" to the version, for example `0.1.0-beta.1`. Set the same `version` in `package.json`, and merge both to `develop` and then to `main`.
2. Push a tag with that version: `git fetch origin && git tag v0.1.0-beta.1 origin/main && git push origin v0.1.0-beta.1`
3. The workflow Release makes the GitHub release and stages the package on npm. Look at it on npmjs.com under "Staged Packages", and approve it with your second factor. Nobody can install it from npm before that.

A version such as `0.1.0-beta.1` gets the tag `beta` on npm, so people install it with `@albertocanojaen/forge@beta`. Only a version without such an ending gets `latest`. The tag `beta` stays on the last beta, so after a release move it too: `npm dist-tag add @albertocanojaen/forge@0.1.0 beta`.

### Connect npm (once)

You need an account on npmjs.com with two-factor login, and npm 11.15 or newer. No token goes to GitHub.

1. Run `npm login`.
2. Reserve the name with an empty version, from a new folder:

   ```sh
   echo '{ "name": "@albertocanojaen/forge", "version": "0.0.1-reserve.0" }' > package.json
   npm stage publish --tag reserve --access public
   ```

   This makes a public placeholder with the version `0.0.0-stage`. Neither approve nor reject the staged version now. When it is the only one and you reject it, npm removes the package, and nobody can use the name for 24 hours.
3. Allow the workflow to stage, and nothing else:

   ```sh
   npm trust github @albertocanojaen/forge --repo albertocanojaen/forge --file release.yml --allow-stage-publish
   ```

4. Push the tag of a release within two days. After that npm forgets a connection that was never used, and step 3 is needed again.
5. Approve the version that came from GitHub, and reject `0.0.1-reserve.0` only after that.
6. When it worked, choose "Require two-factor authentication and disallow tokens" in the settings of the package, under "Publishing access".
