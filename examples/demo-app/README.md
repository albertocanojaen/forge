# Demo app

A one-page shop to try Forge on. It uses the packages of the main project. Run these from the repo root:

```sh
pnpm exec playwright install --with-deps chromium   # once; asks for sudo on Linux
pnpm test:demo                     # writes reports/junit.xml and evidence/ in this folder
node examples/demo-app/server.ts   # serves the shop on http://127.0.0.1:4310
```

## Example stories

Create an issue from one of them:

```sh
cd examples/demo-app/stories
gh issue create --title "Say when the cart is empty" --body-file easy.md
gh issue create --title "Give a discount on large carts" --body-file new-test.md
gh issue create --title "Test the demo app every night" --body-file protected-path.md
```

| Story               | What should happen                             |
| ------------------- | ---------------------------------------------- |
| `easy.md`           | A draft PR with a small change to the page     |
| `new-test.md`       | A draft PR with new logic and new tests for it |
| `protected-path.md` | No PR, because the change is in `.github/`     |
