# .ci — CI/CD tooling

## Purpose

Everything CI runs, as plain scripts that also work locally. GitHub Actions workflows in `.github/workflows/`
only call these scripts, so CI behavior never lives only in YAML.

## Layout

```
.ci/
  scripts/
    check.sh        all PR checks, in order, fail-fast (install, script tests, buf lint, codegen,
                    typecheck, lint, format, test, then integration tests against docker-compose's
                    redis, postgres and mongo, so it needs Docker)
    docker-smoke.sh  starts an API image with only Redis and a new blob volume, and checks it: /health, not root,
                    blobs writable, migrations present, stops cleanly (needs Docker)
    deploy-dev.sh   puts an image on our development instance, without printing where that is (image.yml).
                    deploy-dev.test.sh tests it with a fake gcloud
    proto-breaking.sh  buf breaking against origin/main (or main); skips until main has .proto files,
                       with PROTO_BREAKING_ALLOWED=true (proto-breaking-allowed label) it lists
                       breaking changes without failing
  docker/           support files for the root Dockerfile (entrypoints) — planned
```

Workflows:

| Workflow                      | Trigger                    | Does                                                                                                     |
| ----------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------- |
| `.github/workflows/ci.yml`    | pull requests, push `main` | `check.sh`; on PRs also `proto-breaking.sh`, and builds and smoke tests the API image                    |
| `.github/workflows/image.yml` | push `main`, tag `v*.*.*`  | builds, smoke tests and publishes `ghcr.io/nwebxyz/clipboard-api`; merges go to our development instance |

## Rules

- **Workflows call scripts.** Put new CI logic in `.ci/scripts/` and call it from the workflow.
- **`check.sh` must pass locally** before you push. Every step runs on every PR; don't add steps that are
  skipped silently.
- The Docker job in `ci.yml` builds and smoke tests the `api` image. Add `web` once its Dockerfile target is real.
- A new workspace needs its `package.json` in the Dockerfile's `base` stage, or the image build fails.
- **The `proto-breaking-allowed` label** makes the Protobuf breaking check list what breaks without failing the PR. Use it only for breaking
  contract changes before the first release, and say why in the PR body. After the first release, a breaking
  change needs a new `v2` package instead.
- No secrets in this folder or the workflows. Use GitHub secrets, and only `GITHUB_TOKEN` for GHCR.
- Hosted deployment (Cloud Run, Cloudflare Pages) is configured outside this repo. Don't add deploy steps for it.
  The one exception is the `deploy-dev` job in `image.yml`. Its settings are the repository secrets `GCP_DEPLOY_*`:
  never write their values here, and never print them, an address or gcloud's own output. It runs only when the repository variable
  `DEPLOY_DEV` is `true`, and signs in without a stored key.
- Pin the actions of `image.yml` to a commit: it publishes and deploys.

## Commands

```sh
.ci/scripts/check.sh
go run github.com/rhysd/actionlint/cmd/actionlint@latest   # lint workflows (or use the actionlint binary)
```
