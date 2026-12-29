# SPDX-License-Identifier: AGPL-3.0-or-later

FROM node:26-trixie
ARG WB=0.2.130
RUN apt-get update && apt-get install -y --no-install-recommends clang llvm lld brotli zstd python3 pkg-config gcc-mingw-w64-x86-64 g++-mingw-w64-x86-64 && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@11.27.0
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
RUN curl --retry 5 -fsSL https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain 1.100.1 --target wasm32-unknown-unknown --target x86_64-pc-windows-gnu
RUN set -e; B=wasm-bindgen-$WB-x86_64-unknown-linux-musl; U=https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$WB/$B.tar.gz; \
    curl --retry 5 -fsSL $U -o /tmp/$B.tar.gz; curl --retry 5 -fsSL $U.sha256sum -o /tmp/s; \
    echo "$(cut -d' ' -f1 /tmp/s)  /tmp/$B.tar.gz" | sha256sum -c -; tar -xzf /tmp/$B.tar.gz -C /tmp; install /tmp/$B/wasm-bindgen /opt/cargo/bin/; wasm-bindgen --version
WORKDIR /src
