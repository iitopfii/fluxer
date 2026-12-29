#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Builds everything the Windows app needs except the installer itself. Run it in the image from the
# Dockerfile next to it, with a checkout with LF line endings on /src and an empty folder on /out.

set -euo pipefail

: "${BUILD_VERSION:?set it to a version above the last one, from the UTC time, such as 2026.1229.161000}"
: "${FLUXER_DEFAULT_INSTANCE:?set it to the address of your server, such as https://chat.example.com}"
: "${FLUXER_RELEASES_URL:?set it to the page with your releases, such as https://github.com/you/fluxer/releases}"
export BUILD_VERSION FLUXER_DEFAULT_INSTANCE FLUXER_RELEASES_URL
export CI=1 NODE_ENV=production BUILD_CHANNEL=stable FLUXER_OFFLINE=1 FLUXER_POINTER_EDITION=1 FLUXER_SKIP_NATIVE=true

addons=(app-store gateway-socket hardware-encoder platform-info webauthn win-clipboard win-game-capture
    win-process-loopback win-shell windows-input-hook)

cd /src
NODE_ENV=development ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile
cargo build --release --locked -p fluxer-ci --no-default-features
cp target/release/fluxer-ci /tmp/fluxer-ci
export FLUXER_CI_BIN=/tmp/fluxer-ci

pnpm --filter fluxer_app build:desktop
(cd fluxer_desktop && node scripts/build.mjs --use-shared-renderer)
mkdir -p /out/addons
cp -a fluxer_desktop/dist /out/dist
cp -a fluxer_app/dist /out/dist/renderer

# napi asks for libnode.dll on this target, although the addons find Node's functions at run time.
mkdir -p /tmp/libnode
echo "" | x86_64-w64-mingw32-gcc -shared -x c - -o /tmp/libnode/libnode.dll
export LIBNODE_PATH=/tmp/libnode
export CC_x86_64_pc_windows_gnu=x86_64-w64-mingw32-gcc CXX_x86_64_pc_windows_gnu=x86_64-w64-mingw32-g++
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=x86_64-w64-mingw32-gcc
packages=()
for addon in "${addons[@]}"; do packages+=(-p "fluxer_${addon//-/_}"); done
cargo build --release --locked --target x86_64-pc-windows-gnu "${packages[@]}"
for addon in "${addons[@]}"; do
    cp "target/x86_64-pc-windows-gnu/release/fluxer_${addon//-/_}.dll" "/out/addons/$addon.win32-x64-msvc.node"
done
