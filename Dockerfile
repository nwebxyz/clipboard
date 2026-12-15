# syntax=docker/dockerfile:1
#
# SKELETON — the web, api and all-in-one targets are completed when apps/web
# and services/api have code. The shared base/deps/build stages are complete.
#
# Targets:
#   docker build --target web        -t clipboard-web .   # static web app
#   docker build --target api        -t clipboard-api .   # ConnectRPC backend
#   docker build --target all-in-one -t clipboard .       # web + api + Redis + MongoDB
#
# The web app's configuration is fixed at build time, and .env never reaches an
# image build (.dockerignore): pass VITE_API_URL as a build argument, e.g.
#   docker build --target web --build-arg VITE_API_URL=https://api.example.com -t clipboard-web .

ARG NODE_VERSION=26

# ── base: Node + the Yarn release stored in the repo ─────────────────────────
FROM node:${NODE_VERSION}-slim AS base
# Node 26 images ship without yarn or corepack. Any yarn binary works: it hands
# off to the Yarn 4 release in .yarn/releases via yarnPath.
RUN npm install -g yarn && yarn --version
WORKDIR /repo
COPY .yarnrc.yml package.json yarn.lock ./
COPY .yarn/releases .yarn/releases

# ── deps: install workspace dependencies ────────────────────────────────────
FROM base AS deps
COPY packages/proto/package.json packages/proto/
COPY packages/proto-gen/package.json packages/proto-gen/
# TODO: copy the package.json of every workspace as it gains one
#       (apps/web, services/api, packages/protocol, packages/crypto, packages/config).
RUN yarn install --immutable

# ── build: codegen + build everything ───────────────────────────────────────
FROM deps AS build
COPY . .
RUN yarn codegen
# TODO: RUN yarn build --filter=!@clipboard/web   (once services/api exists).
#       The web app is built in the stages that serve it, with VITE_API_URL.

# ── web: static files behind a small web server ─────────────────────────────
FROM build AS web
# The API the web app calls (docs/configuration.md). The default, "/", is the
# web app's own origin, so one image works behind any hostname with a reverse
# proxy that sends the API's requests to the api service. Or the API's URL, or
# "mock" for the demo with no API.
ARG VITE_API_URL=/
# TODO: RUN yarn workspace @clipboard/web build (it reads VITE_API_URL), then
#       switch to a small static server image (e.g. caddy or nginx) and copy
#       /repo/apps/web/dist into it. Expose 8080.
CMD ["node", "-e", "console.log('clipboard web: skeleton target, not implemented yet')"]

# ── api: ConnectRPC backend ─────────────────────────────────────────────────
FROM build AS api
# TODO: production-only install, copy services/api/dist, run as non-root.
ENV PORT=8080
EXPOSE 8080
CMD ["node", "-e", "console.log('clipboard api: skeleton target, not implemented yet')"]

# ── all-in-one: web + api + Redis + MongoDB in one container ─────────────────
FROM build AS all-in-one
# TODO: add Redis and MongoDB, a process supervisor (config in .ci/docker/),
#       STORAGE_DRIVER=disk with a /data volume, and serve web + api on 8080,
#       the web app built with VITE_API_URL=/ (both on one origin).
VOLUME ["/data"]
EXPOSE 8080
CMD ["node", "-e", "console.log('clipboard all-in-one: skeleton target, not implemented yet')"]
