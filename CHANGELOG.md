# Changelog

What changed for people who use Forge, the newest first. The release takes its notes from here.

## Unreleased

### New

- The package has the name `getforge`. The command is still `forge`. If you have an earlier version, run `npm uninstall --global forge` before you install this one.
- A story that waits for another one does not start: not on the local page, and not with the label added by hand.
- When Node itself crashes in the tests, they run once more. A crash does not count as a failed test, and starts no further round.
- `SECURITY.md` with a private way to report a problem, `CONTRIBUTING.md`, and a list of known limits.

### Corrected

- `forge init` and the setup page do not replace a workflow that other repos call.

## Before

The versions up to 0.1.0-alpha.10 are on the [page of the releases](https://github.com/albertocanojaen/forge/releases), without a list of changes.
