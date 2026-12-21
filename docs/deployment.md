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

Then, as the last stage, the **smoke tests** ([`e2e/`](../e2e)) run anonymous people in real Chromium tabs against
the built web app, the API, Redis and real storage: once with `STORAGE_DRIVER=disk`, once with `s3` on RustFS, an
S3-compatible server. They run on every push to `main`, and on a pull request while it has the `smoke-tests` label.
Locally: `.ci/scripts/smoke.sh` (needs Docker). There's no GCS suite: the GCS driver has its unit tests, and the
browser side of a bucket is the same as for S3.

Docker builds of the `web` and `api` targets are added to CI once those targets have code.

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
