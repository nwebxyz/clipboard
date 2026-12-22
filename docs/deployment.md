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

On pull requests, a second job builds the `api` image and starts it with [`.ci/scripts/docker-smoke.sh`](../.ci/scripts/docker-smoke.sh).
The `web` target is added once it's more than a skeleton.

## Images

[`.github/workflows/image.yml`](../.github/workflows/image.yml) builds the Dockerfile's `api` target for `linux/amd64`,
starts it with the same smoke test, and publishes it to the GitHub Container Registry:

| `ghcr.io/nwebxyz/clipboard-api` | Is                          | Published by |
| ------------------------------- | --------------------------- | ------------ |
| `:0.1.0`                        | a release                   | a tag        |
| `:sha-<commit>`                 | one commit on `main`        | a merge      |
| `:main`                         | the newest commit on `main` | a merge      |

Merges build one at a time. If several wait, only the newest gets an image. There is no `latest`, and no image of the web
app yet: its Dockerfile target is a skeleton.

## Releases

A maintainer tags the newest commit on `main`, or an older one with `--target <commit>`:

```bash
gh release create v0.1.0 --generate-notes
```

`image.yml` then builds that commit and publishes it as `0.1.0`. Release tags can't be moved or deleted, so a mistake gets
a new version.

Don't re-run an old run of `image.yml` on `main`: it puts that commit back on `:main` and on the development instance until
the next merge.

## The hosted clipboard.now

The hosted service runs on NWEB's own infrastructure:

- `apps/web` is built from this repo and served by **Cloudflare Pages**.
- `services/api` runs on **Google Cloud Run** from the `api` image.

`main` runs on a development instance, and clipboard.now runs a release. The `deploy-dev` job in `image.yml` updates the
development API after a merge. It runs only in this repository, with settings that are repository secrets.

That deployment configuration is maintained privately, outside this repository. Nothing here depends on it,
and changes here must not assume it.
