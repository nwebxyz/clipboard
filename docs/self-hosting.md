# Self-hosting

> **Status:** the API image works. The web image is still a skeleton that prints a message and exits, so
> `docker compose --profile app up` gives you a working API and no web app yet. This page describes the target setup.
> Released API images are at `ghcr.io/nwebxyz/clipboard-api:<version>`.

clipboard.now runs anywhere Docker runs. It needs no Firebase, no specific cloud and no Cloudflare.

## Option 1: Docker Compose (recommended)

Each component runs in its own container. Out of the box it needs only Redis: the API stores blobs on a volume
(`STORAGE_DRIVER=disk`), and with login off (the default) it uses no database.

| Service    | Image / target       | Profile    | Purpose                                                        |
| ---------- | -------------------- | ---------- | -------------------------------------------------------------- |
| `web`      | `Dockerfile` → `web` | `app`      | Static web app                                                 |
| `api`      | `Dockerfile` → `api` | `app`      | ConnectRPC backend, blobs on the `blob-data` volume            |
| `redis`    | `redis:7`            | (always)   | Ephemeral state                                                |
| `postgres` | `postgres:17`        | `postgres` | The database, needed once login is on                          |
| `mongo`    | `mongo:8`            | `mongodb`  | The database instead of PostgreSQL (`DATABASE_DRIVER=mongodb`) |

```sh
cp .env.sample .env      # adjust as needed
docker compose --profile app up -d
```

Add `--profile postgres` when you turn login on. To store blobs in a bucket instead of on disk, set `STORAGE_DRIVER` and
the bucket's settings in `.env` ([storage](#storage)).
Without `--profile app`, only `redis` starts (plus the profiles you name). That's the development setup.

The web app's configuration is built into the `web` image. Compose passes `VITE_API_URL` from `.env` to the image
build as a build argument, and defaults it to `http://localhost:8080`, where `api` listens. That matches the
default `CORS_ORIGINS`, `http://localhost:5173`, where `web` listens. On a server, set these in `.env`, then rebuild
with `docker compose --profile app up -d --build`:

- `VITE_API_URL` and `API_PUBLIC_URL`: the API's public URL. The web app calls the first. The second is in the upload and
  download URLs the API signs when blobs are on disk; left out, they point at `localhost` and no other device can use
  them.
- `CORS_ORIGINS`: the web app's public URL.

## Option 2: your own platform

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

With blobs on disk, also set the API's `API_PUBLIC_URL` to its address as browsers reach it, with the path if there is
one (`https://example.com/api`).

Point the platform's health checks at the API's `GET /health`: it answers 200 without any credentials, even with
`TRUSTED_PROXY_SECRET` set.

The Contact page shows `hello@clipboard.now` unless you pass your own address with
`--build-arg VITE_CONTACT_EMAIL=you@example.com`. Pass it empty for no Contact page. With Compose, set it in `.env`.

### Pages and search engines

If you serve the web app's files yourself, answer each address with the file of that name plus `.html`: `/contact` with
`contact.html`, `/login/email` with `login/email.html` (built only with email login), and each language's pages the same
way, `/vi` with `vi.html` and `/vi/contact` with `vi/contact.html`. There's a `vi` folder too, so look for the file
first (`try_files $uri $uri.html $uri/index.html =404` in nginx). Answer any address with no file with `404.html` and a 404 status, or
with the nearest one (`vi/404.html` under `/vi/`). A server that sends `index.html` for everything also works, but then
a wrong address looks like the home page to search engines, and so does every language.

To be found in search, build with `--build-arg VITE_SITE_URL=https://clip.example.com`, your own address, and
`--build-arg VITE_PRERENDER=true`, which writes each page's text into its HTML. Both are off by default. With the
second, pages have a few lines of inline script that keep English from flashing by before a visitor's own language. A
content security policy that blocks inline scripts brings the flash back, and breaks nothing.
`robots.txt` lets every crawler in: put your instance behind a login or a firewall to keep it private.

The API is stateless, so run as many instances as you need, pointed at the same Redis, database and storage (and
cache Redis, if you [use one](#cache-optional)).

## Storage

- `STORAGE_DRIVER=disk` (the default): blobs on a local path (`STORAGE_DISK_PATH`). Simple, single instance only.
- `STORAGE_DRIVER=s3`: any S3-compatible service (RustFS, MinIO, AWS S3, Cloudflare R2, GCS through its S3 interop).
  `S3_ENDPOINT` must be an address that both the API and your users' browsers reach.
- `STORAGE_DRIVER=gcs`: Google Cloud Storage (`GCS_BUCKET`). Not tested against a real bucket yet.

With `disk`, give the blobs a folder of their own: outside any folder a web server serves (an nginx or Apache document
root, for example) and outside the API's code. What's in it are bytes other people uploaded, so nothing but the API
should serve them, and only through its `/blobs/` routes. The folders and files the API makes there are for its own
user only (700 and 600) and never executable. If you create `STORAGE_DISK_PATH` yourself, give it to the API's user
alone too (`chmod 700`). In the Docker image that user has ID 1000: a named volume on `/data/blobs` works as it is, and
a folder of the host mounted there needs `chown 1000:1000`.

You run or rent the bucket yourself: Docker Compose doesn't include one. Create it private (no public access or website
hosting), and set its CORS rule, permissions and lifecycle rules first
([setting up a bucket](items.md#setting-up-a-bucket)).

`s3` or `gcs` is required when you run more than one API instance.

Blobs are always end-to-end encrypted before upload. Expired items are removed by the API's cleanup job.

## Login

Login is off by default (`AUTH_PROVIDER=none`), giving an anonymous-only instance. To turn it on:

1. Create a Firebase project, add a web app to it, and enable the sign-in providers you want under
   Authentication (Google, GitHub, Microsoft, Apple, Facebook or X). For email login, enable Email/Password with
   Email link (passwordless sign-in). Add the web app's domain to the authorized domains: email sign-in links open
   there.
2. Set `AUTH_PROVIDER=firebase` and `FIREBASE_PROJECT_ID` for the API.
3. Build the web app with `VITE_AUTH_PROVIDER=firebase` and all four `VITE_FIREBASE_*` values from the Firebase web
   app's settings, and `VITE_LOGIN_PROVIDERS` listing the providers you enabled (default `google`). Without one of
   the four values the web app runs anonymous-only and logs a warning. With Docker, pass them as build arguments:

   ```sh
   docker build --target web --build-arg VITE_AUTH_PROVIDER=firebase \
     --build-arg VITE_FIREBASE_API_KEY=… --build-arg VITE_FIREBASE_AUTH_DOMAIN=… \
     --build-arg VITE_FIREBASE_PROJECT_ID=… --build-arg VITE_FIREBASE_APP_ID=… \
     --build-arg VITE_LOGIN_PROVIDERS=google,github,email -t clipboard-web .
   ```

   Compose passes them from `.env`.

Login opens the provider in a pop-up window, so the browser must allow pop-ups from the web app. Email login sends a
sign-in link that opens `/login/email`, a page of the app ([its files](#pages-and-search-engines)).

Login needs a database for the signed-in users and their devices: PostgreSQL by default (`POSTGRES_URL`; with
Compose, add `--profile postgres`), or MongoDB (`DATABASE_DRIVER=mongodb`, `MONGODB_URI`, `--profile mongodb`). The
API creates its PostgreSQL tables itself when it starts. With login off, it connects to no database.

## Cache (optional)

With login on, every signed-in call reads the caller's user and device from the database. Point `CACHE_REDIS_URL` at
a Redis and the API keeps copies of both there, for `CACHE_USERS_TTL` and `CACHE_DEVICES_TTL` (`5m` by default), so the
database answers only the first call of a burst. Without it, nothing changes. See
[caching database reads](architecture.md#caching-database-reads).

- **Its own Redis, or another database on yours**: `CACHE_REDIS_URL=redis://redis:6379/1` with Compose. A server of its
  own may evict keys under memory pressure (`maxmemory-policy allkeys-lru`): every key expires anyway, and an evicted
  copy only costs a database read. Never turn eviction on for the server `REDIS_URL` names, or clipboards are lost.
- **It may go down.** Calls then read the database, the API logs each cache call that failed, and it starts without
  waiting for the cache.
- **A tier your payments system changes applies up to `CACHE_USERS_TTL` later.** Lower it if that's too long, or turn
  the user cache off with `CACHE_USERS_ENABLED=false`. A change to a device applies at once.

## HTTPS

Serve the web app over HTTPS, or open it on `localhost`. Browsers provide WebCrypto, which every item is encrypted and
decrypted with, only in a secure context, so on a plain-HTTP LAN address such as `http://192.168.1.20:8080` the app
can't encrypt or decrypt anything. Put a reverse proxy with a certificate in front of the web app.

## Behind a proxy

If a reverse proxy or CDN sits in front of the API, set `TRUSTED_IP_HEADER` to the header it uses for the client
IP. "On this network" groups devices by public IP, so getting it wrong groups everyone together.

If the API can also be reached without the proxy, for example at a platform's own URL, anyone could call it there and
put any IP in that header. Have the proxy add a header with a secret of at least 32 random letters and digits to every request
it sends the API, and set `TRUSTED_PROXY_SECRET` to it (and `TRUSTED_PROXY_SECRET_HEADER`, unless the header is
`X-Proxy-Secret`): the API then refuses every request without it. See
[going around the proxy](security.md#going-around-the-proxy).

With blobs on disk, the API also serves the uploads and downloads, under `/blobs/`. A proxy that sends only some paths to
the API must send that one too, and must accept bodies of `ITEM_PART_SIZE`, 16 MB by default. nginx, for example, takes
1 MB unless you set `client_max_body_size`.

## Limits

Self-hosted defaults are item sizes up to 10 GB, unlimited devices per clipboard, and one clipboard at a time for
anonymous users. Items are kept until their clipboard closes. See [configuration.md](configuration.md).

## Troubleshooting

- **If uploads stay at "uploading", check that browsers can reach your storage.** They upload and download straight to
  and from it. With `STORAGE_DRIVER=disk`, that's `API_PUBLIC_URL`: set it to the API's address as browsers reach it, and
  see [behind a proxy](#behind-a-proxy). With `s3` or `gcs`, the bucket's CORS rule must accept requests from the web
  app's origin. A storage service that refuses the browser's cross-origin request looks like a dropped connection, which the tab
  retries without counting, so the upload never fails and never finishes.
