# Instructions for coding agents

One product in one repo, with pnpm and Turborepo.

- `apps/api/`: the API, with NestJS. One folder for each feature.
forge:apps
- `deploy/`: the images and what runs on a server. See `docs/DEPLOY.md`.
- `packages/contracts/`: what the API takes and gives, as Zod schemas. All apps use these types.
forge:packages
- `packages/db/`: the database, with Prisma. One file for each feature in `prisma/schema/`.

An app never imports from another app. Only the API and workers use `@app/db`.

## Commands

- `pnpm dev`: start the database (needs Docker) and all apps
- `pnpm test`: run all tests; no Docker, network or secret is needed
- `pnpm check`: lint, types, tests and builds; must pass

## Rules

- Tests are next to the code and use the test runner of Node, in `*.test.ts`. `startTestApi()` gives a real API with an empty database.
- Change the database with a new folder in `packages/db/prisma/migrations/`, and never change an old one. They run in the order of their names, so its name comes after all others, such as `0005_photos` after `0004_login`. The old version of the app must still work after a migration, because both run during a deployment.
- NestJS gets its values by name here: write `@Inject(NotesService)` in each constructor.
forge:rules
- A new package with tests needs its `junit.xml` in `forge.yml`.
- Write the test first, and put the id of the criterion in its name: `test("AC2 refuses an empty name", ...)`.
- Do only what the issue asks.
- Check everything that comes from outside.
- Never commit secrets, and never print them.
