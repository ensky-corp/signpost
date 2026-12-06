# Agent rules for this repo

This repository is public. Everything committed here — code, comments, docs, commit messages, issues and pull requests — is visible to everyone.

- Never commit account IDs, database IDs, internal hostnames or paths, ticket IDs from other systems, personal data or secrets. Example configuration uses `example.com`.
- Write in English.
- Use pnpm. Before committing, run `pnpm lint && pnpm typecheck && pnpm test`.
- Behaviour is specified in [docs/design.md](docs/design.md). Change the design doc in the same pull request as a behaviour change.
- Tests run inside workerd (`@cloudflare/vitest-pool-workers`). Every behaviour in the design doc should have a test.
- This repo has no deployment pipeline. It is consumed by deployments elsewhere through git tags.
- Issues from outside contributors are only work items once the maintainer adds the `accepted` label.
