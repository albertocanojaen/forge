## Story

As a maintainer, I want the demo app to be tested every night, so that I notice when it breaks.

## Acceptance criteria

- AC1: Given a new workflow `.github/workflows/demo-nightly.yml`, when it is 03:00 UTC, then it runs `pnpm test:demo`.

## Read first

- `.github/workflows/ci.yml`

## Out of scope

- Changes to the demo app
