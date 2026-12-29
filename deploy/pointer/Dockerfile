# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The official Fluxer server with this fork's web app, which adds viewer pointers.
# Set FLUXER_VERSION to the release this fork was last merged with, and SOURCE_REF to a commit of the fork.

ARG FLUXER_VERSION=2026.1229.53243

FROM node:26-trixie AS web
ARG WASM_BINDGEN_VERSION=0.2.130
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH CI=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends brotli clang lld llvm pkg-config python3 zstd \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@11.27.0
RUN curl --retry 5 -fsSL https://sh.rustup.rs \
    | sh -s -- -y --no-modify-path --profile minimal --default-toolchain 1.100.1 --target wasm32-unknown-unknown
RUN set -e; \
    name="wasm-bindgen-${WASM_BINDGEN_VERSION}-$(uname -m)-unknown-linux-musl"; \
    [ "$(uname -m)" != aarch64 ] || name="wasm-bindgen-${WASM_BINDGEN_VERSION}-aarch64-unknown-linux-gnu"; \
    url="https://github.com/wasm-bindgen/wasm-bindgen/releases/download/${WASM_BINDGEN_VERSION}/${name}.tar.gz"; \
    curl --retry 5 -fsSL "$url" -o /tmp/wb.tar.gz; \
    echo "$(curl --retry 5 -fsSL "$url.sha256sum" | cut -d' ' -f1)  /tmp/wb.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/wb.tar.gz -C /tmp; \
    install "/tmp/${name}/wasm-bindgen" /opt/cargo/bin/

ARG SOURCE_REF=feat/stream-viewer-pointers
ADD https://github.com/iitopfii/fluxer.git#${SOURCE_REF} /src
WORKDIR /src
ENV CARGO_BUILD_JOBS=6 RAYON_NUM_THREADS=6 CARGO_TARGET_DIR=/tmp/target
RUN cargo build --release --locked -p fluxer-ci --no-default-features
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile --filter 'fluxer_app...'
ENV FLUXER_CI_BIN=/tmp/target/release/fluxer-ci NODE_ENV=production
# The slow parts are separate steps, so a build that runs out of time goes on from the last finished one.
RUN pnpm --filter fluxer_app wasm:codegen
ARG FLUXER_VERSION
RUN BUILD_VERSION=${FLUXER_VERSION} FLUXER_SELF_HOSTED=true PUBLIC_ASSET_BASE_URL= BUNDLE_LOCAL_ASSETS=true \
    pnpm --filter fluxer_app build
RUN PRECOMPRESS_JOBS=6 sh fluxer_app_proxy/scripts/precompress_assets.sh /src/fluxer_app/dist

FROM ghcr.io/fluxerapp/fluxer:${FLUXER_VERSION}
USER 0:0
COPY --from=web /src/fluxer_app/dist /tmp/web
RUN cd /opt/fluxer/current/app/static \
    && rm -rf assets auth-index.html* index.html* manifest.json* module-map.json* sw.js* version.json* \
    && cp -a /tmp/web/. . \
    && rm -rf /tmp/web \
    && grep -rql fluxer.stream_pointer.v1 assets
USER 65532:65532
LABEL org.opencontainers.image.source="https://github.com/iitopfii/fluxer"
