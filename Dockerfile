# syntax=docker/dockerfile:1
#
# The web target is still a SKELETON: it prints a message and exits.
#
# Targets:
#   docker build --target web        -t clipboard-web .   # static web app
#   docker build --target api        -t clipboard-api .   # ConnectRPC backend
#
# The web app's configuration is fixed at build time, and .env never reaches an
# image build (.dockerignore): pass VITE_API_URL as a build argument, e.g.
#   docker build --target web --build-arg VITE_API_URL=https://api.example.com -t clipboard-web .

ARG NODE_VERSION=26

# ── base: Node, the Yarn release stored in the repo, and every package.json ──
FROM node:${NODE_VERSION}-slim AS base
# Node 26 images ship without yarn or corepack. Any yarn binary works: it hands
# off to the Yarn 4 release in .yarn/releases via yarnPath.
RUN npm install -g yarn && yarn --version
WORKDIR /repo
COPY .yarnrc.yml package.json yarn.lock ./
COPY .yarn/releases .yarn/releases
# Yarn needs every workspace here to accept the lockfile: add new ones.
COPY apps/web/package.json apps/web/
COPY services/api/package.json services/api/
COPY packages/config/package.json packages/config/
COPY packages/crypto/package.json packages/crypto/
COPY packages/proto/package.json packages/proto/
COPY packages/proto-gen/package.json packages/proto-gen/
COPY packages/protocol/package.json packages/protocol/

# ── deps: install workspace dependencies ────────────────────────────────────
FROM base AS deps
RUN yarn install --immutable

# ── build: the source and the generated code ────────────────────────────────
FROM deps AS build
COPY . .
RUN yarn codegen

# ── web: static files behind a small web server ─────────────────────────────
FROM build AS web
# The API the web app calls (docs/configuration.md). The default, "/", is the
# web app's own origin, so one image works behind any hostname with a reverse
# proxy that sends the API's requests to the api service. Or the API's URL, or
# "mock" for the demo with no API.
ARG VITE_API_URL=/
# The address on the Contact page: set your own. Empty for no Contact page.
ARG VITE_CONTACT_EMAIL=hello@clipboard.now
# For search engines (docs/configuration.md): the web app's own address, and
# "true" to write each page's text into its HTML.
ARG VITE_SITE_URL=
ARG VITE_PRERENDER=
# Login (docs/configuration.md): off unless VITE_AUTH_PROVIDER=firebase and all
# four VITE_FIREBASE_* values are given. None of them is a secret.
ARG VITE_AUTH_PROVIDER=none
ARG VITE_LOGIN_PROVIDERS=
ARG VITE_FIREBASE_API_KEY=
ARG VITE_FIREBASE_AUTH_DOMAIN=
ARG VITE_FIREBASE_PROJECT_ID=
ARG VITE_FIREBASE_APP_ID=
# TODO: RUN yarn workspace @clipboard/web build (it reads the VITE_* above), then
#       switch to a small static server image (e.g. caddy or nginx) and copy
#       /repo/apps/web/dist into it. Answer an address with the file of that
#       name plus .html: /contact, /login/email (an email's sign-in link), and
#       each language's /vi and /vi/contact (vi.html, not the vi folder). Any
#       address with no file gets 404.html and a 404 status. Expose 8080.
CMD ["node", "-e", "console.log('clipboard web: skeleton target, not implemented yet')"]

# ── api: ConnectRPC backend ─────────────────────────────────────────────────
FROM build AS api-build
RUN yarn workspace @clipboard/api build

# Only what the API needs at run time. The @clipboard/* packages are bundled
# into dist (services/api/scripts/build.mjs).
FROM base AS api-deps
RUN yarn workspaces focus @clipboard/api --production

FROM node:${NODE_VERSION}-slim AS api
ENV NODE_ENV=production PORT=8080
WORKDIR /app/services/api
COPY --from=api-deps /repo/node_modules /app/node_modules
COPY --from=api-build /repo/services/api/package.json ./
COPY --from=api-build /repo/services/api/dist dist
# Read at startup, next to dist (services/api/src/paths.ts).
COPY --from=api-build /repo/services/api/migrations migrations
# A new volume mounted here takes this owner, so the API can write to it.
RUN mkdir -p /data/blobs && chown node:node /data/blobs
USER node
EXPOSE 8080
CMD ["node", "dist/main.js"]
