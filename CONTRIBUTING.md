# Contributing

1. Open an issue, or comment on an existing one, and agree on the approach before a large change.
2. Create the branch from the issue: `gh issue develop 42 --name feat/42-short-description --base main --checkout`.
3. Open a pull request against `main` that closes the issue. Its title must be a [Conventional Commit](https://www.conventionalcommits.org), because it becomes the commit subject.

Every commit must be signed. Run `npm run lint` and `npm test` before pushing. Code rules are in [AGENTS.md](AGENTS.md).
