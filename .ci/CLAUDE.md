# .ci — CI/CD tooling

## Purpose

Everything CI runs, as plain scripts that also work locally. GitHub Actions workflows in `.github/workflows/`
only call these scripts, so CI behavior never lives only in YAML.

## Layout

```
.ci/
  scripts/
    check.sh        all PR checks, in order, fail-fast (install, buf lint, codegen, typecheck,
                    lint, format, test, then integration tests against docker-compose's
                    redis, postgres and mongo, so it needs Docker)
    proto-breaking.sh  buf breaking against origin/main (or main); skips until main has .proto files,
                       with PROTO_BREAKING_ALLOWED=true (proto-breaking-allowed label) it lists
                       breaking changes without failing
  docker/           support files for the root Dockerfile (entrypoints) — planned
```

Workflows:

| Workflow                        | Trigger                    | Does                                                                 |
| ------------------------------- | -------------------------- | -------------------------------------------------------------------- |
| `.github/workflows/ci.yml`      | pull requests, push `main` | `check.sh`, `proto-breaking.sh` on PRs, Docker builds (when enabled) |
| `.github/workflows/release.yml` | manual (skeleton)          | builds and pushes `ghcr.io/nwebxyz/clipboard-{web,api}`              |

## Rules

- **Workflows call scripts.** Put new CI logic in `.ci/scripts/` and call it from the workflow.
- **`check.sh` must pass locally** before you push. Every step runs on every PR; don't add steps that are
  skipped silently.
- The Docker job in `ci.yml` is off until the Dockerfile targets are real. Turn it on with the repository
  variable `ENABLE_DOCKER_BUILD=true`.
- **The `proto-breaking-allowed` label** makes the Protobuf breaking check list what breaks without failing the PR. Use it only for breaking
  contract changes before the first release, and say why in the PR body. After the first release, a breaking
  change needs a new `v2` package instead.
- No secrets in this folder or the workflows. Use GitHub secrets, and only `GITHUB_TOKEN` for GHCR.
- Hosted deployment (Cloud Run, Cloudflare Pages) is configured outside this repo. Don't add deploy steps for it.

## Commands

```sh
.ci/scripts/check.sh
go run github.com/rhysd/actionlint/cmd/actionlint@latest   # lint workflows (or use the actionlint binary)
```
