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
7. `yarn test`
8. `docker compose up -d --wait redis postgres mongo`, then `yarn test:integration` (the API against real stores)

A second job builds the `api` image and starts it with [`.ci/scripts/docker-smoke.sh`](../.ci/scripts/docker-smoke.sh).
The `web` target is added once it's more than a skeleton.

## Images

[`.github/workflows/release.yml`](../.github/workflows/release.yml) builds and publishes images to the GitHub
Container Registry:

| Image                           | Dockerfile target | Contents                                 |
| ------------------------------- | ----------------- | ---------------------------------------- |
| `ghcr.io/nwebxyz/clipboard-web` | `web`             | Static web app behind a small web server |
| `ghcr.io/nwebxyz/clipboard-api` | `api`             | ConnectRPC backend                       |

The release workflow is a skeleton for now and only runs on manual dispatch.

## The hosted clipboard.now

The hosted service runs on NWEB's own infrastructure:

- `apps/web` is built and served by **Cloudflare Pages**, which builds from this repo.
- `services/api` runs on **Google Cloud Run** from the `api` image.

That deployment configuration is maintained privately, outside this repository. Nothing here depends on it,
and changes here must not assume it.
