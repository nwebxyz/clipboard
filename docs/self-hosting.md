# Self-hosting

> **Status:** the Docker images are skeletons until the web app and the API have code. This page describes the
> target setup. Until then, `docker compose up` only starts the data stores, for development.

clipboard.now runs anywhere Docker runs. It needs no Firebase, no specific cloud and no Cloudflare.

## Option 1: all-in-one container (quick try-out)

One container with the web app, the API, Redis and MongoDB, storing blobs on a volume.

```sh
docker run -p 8080:8080 -v clipboard-data:/data ghcr.io/nwebxyz/clipboard
```

The web app and the API share port 8080, and the web app calls the API on its own origin (`VITE_API_URL=/`), so
the image works behind any hostname. Good for trying it out or a small personal instance. For anything serious,
use Compose.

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

The web app's configuration is built into the `web` image. Compose passes `VITE_API_URL` from `.env` to the image
build as a build argument, and defaults it to `http://localhost:8080`, where `api` listens. That matches the
default `CORS_ORIGINS`, `http://localhost:5173`, where `web` listens. On a server, set `VITE_API_URL` to the API's
public URL and `CORS_ORIGINS` to the web app's in `.env`, then rebuild: `docker compose --profile app up -d --build`.

## Option 3: your own platform

Build the images and run them wherever you like (Kubernetes, Cloud Run, Fly, a VM):

```sh
docker build --target web -t clipboard-web .
docker build --target api -t clipboard-api .
```

The web app's configuration is built into the `web` image, and an image build never reads `.env` (`.dockerignore`
keeps it out): pass `VITE_API_URL` as a build argument. By default it's `/`: the web app calls the API on the origin
it's served from, so one image works behind any hostname, with a reverse proxy in front that sends the API's
requests to the API. A path such as `/api` works the same way. If the API has its own address, build with it, and
add the web app's origin to the API's `CORS_ORIGINS`:

```sh
docker build --target web --build-arg VITE_API_URL=https://api.example.com -t clipboard-web .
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
`VITE_AUTH_PROVIDER=firebase` has no effect yet: the web app runs anonymous-only and logs one warning.

## HTTPS

Serve the web app over HTTPS, or open it on `localhost`. Browsers provide WebCrypto, which every item is encrypted and
decrypted with, only in a secure context, so on a plain-HTTP LAN address such as `http://192.168.1.20:8080` the app
can't encrypt or decrypt anything. Put a reverse proxy with a certificate in front of the web app.

## Behind a proxy

If a reverse proxy or CDN sits in front of the API, set `TRUSTED_IP_HEADER` to the header it uses for the client
IP. "On this network" groups devices by public IP, so getting it wrong groups everyone together.

## Limits

Self-hosted defaults are item sizes up to 10 GB, unlimited devices per clipboard, and one clipboard at a time for
anonymous users. Items are kept until their clipboard closes. See [configuration.md](configuration.md).

## Troubleshooting

- **If uploads stay at "uploading", check your storage's CORS settings.** Browsers upload and download straight to
  and from storage, so with `STORAGE_DRIVER=s3` the bucket must accept requests from the web app's origin. A
  storage service that refuses the browser's cross-origin request looks like a dropped connection, which the tab
  retries without counting, so the upload never fails and never finishes.
