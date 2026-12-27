# AGENTS.md

Instructions for coding agents on this repo: plugins for [camofox-browser](https://github.com/jo-inc/camofox-browser) 1.20.0 and later.

## Layout

- `plugins/<name>/`: one plugin per directory, copied as is by camofox's `scripts/plugin.js install`. Runtime files and README only: no tests, no `package.json`.
- `tests/<name>/`: Jest tests of that plugin. `tests/fixtures/`: synthetic data.

## Checks

```sh
npm ci --ignore-scripts
npm run lint
npm test
```

## Code rules

- Node ESM, no runtime dependency. A plugin only uses `ctx`, Node built-ins and its own files: never import from camofox core or from another plugin. Plugins talk to each other over `ctx.events`.
- `process.env` is read only in a plugin's `config.js`, never in a file that has routes.
- Every route uses `ctx.auth()`. A route is either the target of an MCP tool or listed in `HTTP_ONLY_ROUTES` with a reason.
- Log through `ctx.log`, never `console`.
- At most 5 parameters per function; group more in an object.
- A JSDoc comment on every function. No lint suppression: fix the cause.
- Code, comments and docs in English. Short sentences, no emoji, no em dashes, no marketing words.

## Secrets

Cookies, tokens and PINs never reach logs, events, errors, tests or fixtures. Fixtures are synthetic: no real id, name or text.

## Workflow

1. Open an issue, then branch from it: `gh issue develop <n> --name feat/<n>-slug --base main`.
2. Signed Conventional Commits, one subject per change.
3. Pull request against `main` with `Closes #<n>`, a Conventional Commit title and the checks that ran. Squash merge by the maintainer.
