# @clipboard/api

> Status: partly built — the foundation (config, server, per-call checks, users and rate limits), devices, the live stream with presence, clipboards, joining, object storage, and items. Item events on the stream and the blob sweeps aren't built yet.

The clipboard.now backend: a stateless ConnectRPC server in TypeScript, backed by Redis, a database (PostgreSQL by default, or MongoDB) and object storage (disk, S3-compatible or GCS).

```sh
docker compose up -d                          # Redis; add --profile postgres for login
yarn workspace @clipboard/api dev             # http://localhost:8080, reads the repo-root .env
yarn workspace @clipboard/api test            # unit tests
yarn workspace @clipboard/api test:integration  # needs: docker compose up -d --wait redis postgres mongo
yarn workspace @clipboard/api migrate:create <name>  # new PostgreSQL migration (SQL file)
```

See [CLAUDE.md](./CLAUDE.md) for details and rules.
