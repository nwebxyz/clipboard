# Self-hosting

> **Status:** the Docker images are skeletons until the web app and the API have code. This page describes the
> target setup. Until then, `docker compose up` only starts the data stores, for development.

clipboard.now runs anywhere Docker runs. It needs no Firebase, no specific cloud and no Cloudflare.

## Option 1: all-in-one container (quick try-out)

One container with the web app, the API, Redis and MongoDB, storing blobs on a volume.

```sh
docker run -p 8080:8080 -v clipboard-data:/data ghcr.io/nwebxyz/clipboard
```

Good for trying it out or a small personal instance. For anything serious, use Compose.

## Option 2: Docker Compose (recommended)

Each component runs in its own container:

| Service | Image / target       | Purpose                         |
| ------- | -------------------- | ------------------------------- |
| `web`   | `Dockerfile` → `web` | Static web app                  |
| `api`   | `Dockerfile` → `api` | ConnectRPC backend              |
| `redis` | `redis:7`            | Ephemeral state                 |
| `mongo` | `mongo:8`            | Durable state                   |
| `s3`    | `rustfs/rustfs`      | S3-compatible storage for blobs |

```sh
cp .env.sample .env      # adjust as needed
docker compose --profile app up -d
```

Without `--profile app`, only `redis`, `mongo` and `s3` start. That's the development setup.

## Option 3: your own platform

Build the images and run them wherever you like (Kubernetes, Cloud Run, Fly, a VM):

```sh
docker build --target web -t clipboard-web .
docker build --target api -t clipboard-api .
```

The API is stateless, so run as many instances as you need, pointed at the same Redis, MongoDB and storage.

## Storage

- `STORAGE_DRIVER=disk`: blobs on a local path (`STORAGE_DISK_PATH`). Simple, single instance only.
- `STORAGE_DRIVER=s3`: any S3-compatible service (RustFS, MinIO, AWS S3, Cloudflare R2, GCS through its S3 interop).
  Required when you run more than one API instance.

Blobs are always end-to-end encrypted before upload. Expired items are removed by the API's cleanup job.
Configure a bucket lifecycle rule too, as a safety net.

## Login

Login is off by default (`AUTH_PROVIDER=none`), giving an anonymous-only instance. To turn it on, create a
Firebase project and set `AUTH_PROVIDER=firebase` and `FIREBASE_PROJECT_ID` for the API, and
`VITE_AUTH_PROVIDER=firebase` plus the `VITE_FIREBASE_*` variables when building the web app.

## HTTPS

Serve the web app over HTTPS, or open it on `localhost`. Browsers provide WebCrypto, which every item is encrypted and
decrypted with, only in a secure context, so on a plain-HTTP LAN address such as `http://192.168.1.20:8080` the app
can't encrypt or decrypt anything. Put a reverse proxy with a certificate in front of the web app (see the next
section).

## Behind a proxy

If a reverse proxy or CDN sits in front of the API, set `TRUSTED_IP_HEADER` to the header it uses for the client
IP. "On this network" groups devices by public IP, so getting it wrong groups everyone together.

## Limits

Self-hosted defaults are unlimited item sizes, unlimited devices per clipboard, and one clipboard at a time for
anonymous users. Items are kept until their clipboard closes. See [configuration.md](configuration.md).
