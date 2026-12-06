# Deployment and CI/CD

## Continuous integration

Every pull request and every push to `main` runs [`.github/workflows/ci.yml`](../.github/workflows/ci.yml),
which calls [`.ci/scripts/check.sh`](../.ci/scripts/check.sh). The same script runs locally:

1. `yarn install --immutable`
2. Leak check: nothing internal or local-only is tracked (`.ci/scripts/leak-check.sh`)
3. `buf lint` on the contracts (plus `buf breaking` against `main` in CI)
4. `yarn codegen`
5. `yarn typecheck`
6. `yarn lint`
7. `yarn format:check`
8. `yarn test`

Docker builds of the `web` and `api` targets are added to CI once those targets have code.

## Images

[`.github/workflows/release.yml`](../.github/workflows/release.yml) builds and publishes images to the GitHub
Container Registry:

| Image                           | Dockerfile target | Contents                                   |
| ------------------------------- | ----------------- | ------------------------------------------ |
| `ghcr.io/nwebxyz/clipboard-web` | `web`             | Static web app behind a small web server   |
| `ghcr.io/nwebxyz/clipboard-api` | `api`             | ConnectRPC backend                         |
| `ghcr.io/nwebxyz/clipboard`     | `all-in-one`      | Web + API + Redis + MongoDB, one container |

The release workflow is a skeleton for now and only runs on manual dispatch.

## The hosted clipboard.now

The hosted service runs on NWEB's own infrastructure:

- `apps/web` is built and served by **Cloudflare Pages**, which builds from this repo.
- `services/api` runs on **Google Cloud Run** from the `api` image.

That deployment configuration is maintained privately, outside this repository. Nothing here depends on it,
and changes here must not assume it.
