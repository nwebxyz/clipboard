# Deployment and CI/CD

## Continuous integration

Every pull request and every push to `main` runs [`.github/workflows/ci.yml`](../.github/workflows/ci.yml),
which calls [`.ci/scripts/check.sh`](../.ci/scripts/check.sh). The same script runs locally:

1. `yarn install --immutable`
2. `buf lint` on the contracts (plus `buf breaking` against `main` in CI)
3. `yarn codegen`
4. `yarn typecheck`
5. `yarn lint`
6. `yarn format:check`
7. `yarn test`, and before that the tests of the scripts in `.ci/scripts`
8. `docker compose up -d --wait redis postgres mongo`, then `yarn test:integration` (the API against real stores)

A second job builds the `api` image and starts it with [`.ci/scripts/docker-smoke.sh`](../.ci/scripts/docker-smoke.sh).
The `web` target is added once it's more than a skeleton.

## Images

[`.github/workflows/image.yml`](../.github/workflows/image.yml) builds the Dockerfile's `api` target once for every
commit on `main` and publishes it to the GitHub Container Registry, for `linux/amd64`:

| `ghcr.io/nwebxyz/clipboard-api` | Is                          | Moves            |
| ------------------------------- | --------------------------- | ---------------- |
| `:0.1.0`                        | a release                   | never            |
| `:sha-<commit>`                 | one commit on `main`        | never            |
| `:main`                         | the newest commit on `main` | with every merge |

There is no image of the web app yet: its Dockerfile target is a skeleton.

## Releases

A maintainer tags a commit on `main`:

```bash
gh release create v0.1.0 --target <commit> --generate-notes
```

Without `--target`, GitHub tags the newest commit.

[`.github/workflows/release.yml`](../.github/workflows/release.yml) then gives the image of that commit the version as a
second tag. It builds nothing, so a release is exactly the image made when that commit reached `main`. It stops if CI hasn't passed on the
commit or its image is missing: fix that and re-run it. Release tags can't be moved or deleted, so a mistake gets a new
version.

## The hosted clipboard.now

The hosted service runs on NWEB's own infrastructure:

- `apps/web` is built from this repo and served by **Cloudflare Pages**.
- `services/api` runs on **Google Cloud Run** from the `api` image.

`main` runs on a development instance, and clipboard.now runs a release.

That deployment configuration is maintained privately, outside this repository. Nothing here depends on it,
and changes here must not assume it.
