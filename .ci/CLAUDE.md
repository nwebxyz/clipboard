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
    smoke.sh        the browser smoke tests (e2e/): builds the API and the web app, then for each
                    suite (default: disk s3) starts its services from e2e/compose.yml and the API
                    with e2e/env/<suite>.env, and runs Playwright; Playwright arguments go after --
  docker/           support files for the root Dockerfile (entrypoints) — planned
```

Workflows:

| Workflow                        | Trigger                    | Does                                                                                               |
| ------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------- |
| `.github/workflows/ci.yml`      | pull requests, push `main` | `check.sh`, `proto-breaking.sh` on PRs, then `smoke.yml` (see below), Docker builds (when enabled) |
| `.github/workflows/smoke.yml`   | called by `ci.yml`, manual | `smoke.sh disk s3`; on failure keeps the reports and logs for 7 days                               |
| `.github/workflows/release.yml` | manual (skeleton)          | builds and pushes `ghcr.io/nwebxyz/clipboard-{web,api}`                                            |

## Rules

- **Workflows call scripts.** Put new CI logic in `.ci/scripts/` and call it from the workflow.
- **`check.sh` must pass locally** before you push. Every step runs on every PR; don't add steps that are
  skipped silently.
- The Docker job in `ci.yml` is off until the Dockerfile targets are real. Turn it on with the repository
  variable `ENABLE_DOCKER_BUILD=true`.
- **Smoke tests are CI's last stage.** They run after `check` on every push to `main`. On a pull request they run
  only while it has the **`smoke-tests` label** (add it to run them; they run again on each push until you remove
  it), because they take minutes and Docker. They can also be run by hand on any branch from the Actions tab
  (_Smoke tests_ → _Run workflow_). A change to `e2e/` or `smoke.sh` must pass `smoke.sh` locally first.
- **When the repo is public, swap the label for an approval gate.** Environments with required reviewers work on
  private repositories only on GitHub Enterprise, so for now the manual trigger is the label. Then:
  1. Create an environment, say `smoke`, with the maintainers as required reviewers (_Settings_ → _Environments_).
  2. In `ci.yml`, run the `smoke` job on every pull request (drop the label from its `if:`).
  3. In `smoke.yml`, give the job `environment: smoke` on pull requests only, so a push to `main` runs it at once:
     `environment: ${{ github.event_name == 'pull_request' && 'smoke' || '' }}`.
  4. Delete the `smoke-tests` label and update this file and [docs/deployment.md](../docs/deployment.md). The
     edge-case suite stays manual on `main`.
- **The `proto-breaking-allowed` label** makes the Protobuf breaking check list what breaks without failing the PR. Use it only for breaking
  contract changes before the first release, and say why in the PR body. After the first release, a breaking
  change needs a new `v2` package instead.
- No secrets in this folder or the workflows. Use GitHub secrets, and only `GITHUB_TOKEN` for GHCR.
- Hosted deployment (Cloud Run, Cloudflare Pages) is configured outside this repo. Don't add deploy steps for it.

## Commands

```sh
.ci/scripts/check.sh
.ci/scripts/smoke.sh                                       # needs Docker; see e2e/CLAUDE.md
go run github.com/rhysd/actionlint/cmd/actionlint@latest   # lint workflows (or use the actionlint binary)
```
