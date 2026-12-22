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
    image-exists.sh  whether an image is in the registry (image.yml)
    newest-on-main.sh  whether this run's commit is still the newest on main (image.yml)
    release.sh      gives the image of a tagged commit its version, and makes the GitHub release (release.yml)
    test/           tests of the three scripts above, with fake docker and gh commands: test/run.sh
    proto-breaking.sh  buf breaking against origin/main (or main); skips until main has .proto files,
                       with PROTO_BREAKING_ALLOWED=true (proto-breaking-allowed label) it lists
                       breaking changes without failing
  docker/           support files for the root Dockerfile (entrypoints) — planned
```

Workflows:

| Workflow                        | Trigger                    | Does                                                                                             |
| ------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------ |
| `.github/workflows/ci.yml`      | pull requests, push `main` | `check.sh`, `proto-breaking.sh` on PRs, builds and smoke tests the API image                     |
| `.github/workflows/image.yml`   | push `main`                | publishes `ghcr.io/nwebxyz/clipboard-api:sha-<commit>`, moves the tag `main` to it, announces it |
| `.github/workflows/release.yml` | tag `v*.*.*`               | gives the commit's image the tag `X.Y.Z` (`release.sh`), without building                        |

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
  The one exception is the `announce` job in `image.yml`, which tells the private repo that there is a new image. What it
  calls is in GitHub secrets: never write those names here.
- **An image is built once per commit** and never replaced. Of its tags, only `main` moves.
- Pin the actions of workflows that publish (`image.yml`, `release.yml`) to a commit.

## Commands

```sh
.ci/scripts/check.sh
go run github.com/rhysd/actionlint/cmd/actionlint@latest   # lint workflows (or use the actionlint binary)
```
