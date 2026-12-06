# .ci — CI/CD tooling

## Purpose

Everything CI runs, as plain scripts that also work locally. GitHub Actions workflows in `.github/workflows/`
only call these scripts, so CI behavior never lives only in YAML.

## Layout

```
.ci/
  scripts/
    check.sh        all PR checks, in order, fail-fast (install, leak check, buf lint, codegen,
                    typecheck, lint, format, test)
    leak-check.sh   fails if local-only or internal material is tracked
    proto-breaking.sh  buf breaking against origin/main (or main); skips until main has packages/proto
  docker/           support files for the root Dockerfile (entrypoints, all-in-one supervisor config) — planned
```

Workflows:

| Workflow                        | Trigger                    | Does                                                                 |
| ------------------------------- | -------------------------- | -------------------------------------------------------------------- |
| `.github/workflows/ci.yml`      | pull requests, push `main` | `check.sh`, `proto-breaking.sh` on PRs, Docker builds (when enabled) |
| `.github/workflows/release.yml` | manual (skeleton)          | builds and pushes `ghcr.io/nwebxyz/clipboard{,-web,-api}`            |

## Rules

- **Workflows call scripts.** Put new CI logic in `.ci/scripts/` and call it from the workflow.
- **`check.sh` must pass locally** before you push. Every step runs on every PR; don't add steps that are
  skipped silently.
- **The leak check is the only place its patterns are spelled out.** It blocks tracked `docs/superpowers/` and
  `.superpowers/` files and internal references. Extend the pattern there, never weaken it to make a PR pass.
- The Docker job in `ci.yml` is off until the Dockerfile targets are real. Turn it on with the repository
  variable `ENABLE_DOCKER_BUILD=true`.
- No secrets in this folder or the workflows. Use GitHub secrets, and only `GITHUB_TOKEN` for GHCR.
- Hosted deployment (Cloud Run, Cloudflare Pages) is configured outside this repo. Don't add deploy steps for it.

## Commands

```sh
.ci/scripts/check.sh
.ci/scripts/leak-check.sh
go run github.com/rhysd/actionlint/cmd/actionlint@latest   # lint workflows (or use the actionlint binary)
```
