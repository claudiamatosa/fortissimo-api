# node:24.18.1-bookworm-slim, pinned by digest (the index of 2026-07-30 for linux/amd64 and linux/arm64).
ARG NODE_IMAGE=node:24.18.1-bookworm-slim@sha256:235600a8101ab264e117b1768e925532262668dc9b581ef1dd7d96ced463b8e7

FROM ${NODE_IMAGE} AS build
WORKDIR /app
# Two dependencies come from GitHub and are built by a prepare script, which needs git.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
# The install script of onnxruntime-node would download CUDA libraries from outside the lock file.
ENV ONNXRUNTIME_NODE_INSTALL=skip
RUN npm ci
# Fails the build when a git dependency was installed without the folder that a prepare script makes.
RUN test -f node_modules/@claudiamatosa/fortissimo-core/dist/engine/types.js \
 && test -f node_modules/@claudiamatosa/homr-web/dist/node/index.js \
 || { echo "A prepare script did not run: dist is missing in fortissimo-core or homr-web" >&2; exit 1; }
COPY tsconfig.json tsconfig.build.json ./
COPY schema ./schema
COPY src ./src
RUN npm run build \
 && npm prune --omit=dev \
 && npm cache clean --force \
 && rm -rf /root/.npm
# Pruning must keep the built folders.
RUN test -f node_modules/@claudiamatosa/fortissimo-core/dist/engine/types.js \
 && test -f node_modules/@claudiamatosa/homr-web/dist/node/index.js \
 || { echo "Pruning removed dist of fortissimo-core or homr-web" >&2; exit 1; }

FROM ${NODE_IMAGE}
# ffmpeg decodes the recordings. The shared libraries that onnxruntime-node and
# @napi-rs/canvas load are in the base image.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir /data /models \
 && chown node:node /data /models
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY schema ./schema
COPY package.json healthcheck.mjs ./

# Sandbox and error details are off only when NODE_ENV is production.
ENV NODE_ENV=production
# Uploads and results.
ENV DATA_DIR=/data
# The audio and sheet music models, downloaded on the first job.
ENV MODELS_DIR=/models
# onnxruntime-node contains telemetry of Microsoft. The server also sets this: a second guard.
ENV ORT_DISABLE_TELEMETRY=1
# With this, glibc returns large blocks to the system when the thread of a job ends: 205 MB after a job with it, about 1 GB without.
ENV MALLOC_MMAP_THRESHOLD_=131072

VOLUME ["/data", "/models"]
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --start-interval=2s --retries=3 CMD ["node", "healthcheck.mjs"]
CMD ["node", "dist/main.js"]
