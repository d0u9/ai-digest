# ai-digest: see DESIGN.md. Built for linux/amd64 and linux/arm64.

# Pages and the bundled tool are the same for every architecture: build them
# once, natively, not under emulation.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
# git for the tests of the archive step.
RUN apk add --no-cache git
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY tool/package.json tool/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
COPY contract contract
COPY shared shared
COPY tool tool
COPY web web
# The tests compare these with the code.
COPY AGENTS.md DESIGN.md OWNERSHIP.md README.md Dockerfile ./
RUN npm test --workspace tool && npm run build

# codex: the newest stable release when the image is built, not pinned. ADD asks
# the server whether the file has changed, so the build cache never keeps an old
# one, as it would for a download in RUN. The musl build is static.
FROM --platform=$BUILDPLATFORM node:24-alpine AS codex-amd64
ADD https://github.com/openai/codex/releases/latest/download/codex-x86_64-unknown-linux-musl.tar.gz /codex.tar.gz
FROM --platform=$BUILDPLATFORM node:24-alpine AS codex-arm64
ADD https://github.com/openai/codex/releases/latest/download/codex-aarch64-unknown-linux-musl.tar.gz /codex.tar.gz
FROM codex-$TARGETARCH AS codex
RUN tar -xzf /codex.tar.gz -C /tmp && install -m 0755 /tmp/codex-*-unknown-linux-musl /codex

FROM node:24-alpine
# Links the GHCR package to this repository.
LABEL org.opencontainers.image.source=https://github.com/d0u9/ai-digest
ARG AI_DIGEST_VERSION=dev

# git and ssh for archive's push. codex warns that bubblewrap is missing: it is
# for the commands of its shell, which it has not got here. npm and the other
# package managers are never run here.
RUN apk add --no-cache git openssh-client \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY --from=codex /codex /usr/local/bin/codex
# A release that does not start here must not be published.
RUN codex --version
COPY --from=build /src/tool/dist/ai-digest.mjs /app/ai-digest.mjs
COPY --from=build /src/tool/assets /app/assets
COPY --from=build /src/web/dist /app/web

# The container runs as the deploying user's uid (compose `user:`), which has
# no home here; codex keeps its login in the mounted /codex.
ENV AI_DIGEST_VERSION=${AI_DIGEST_VERSION} \
    AI_DIGEST_ASSETS=/app/assets \
    CODEX_HOME=/codex \
    HOME=/tmp
ENTRYPOINT ["node", "/app/ai-digest.mjs"]
