# Viewer pointers for your own team

This fork lets viewers point on a shared screen. These files run it for a team.

## Server

`Dockerfile` puts this fork's web app on the official server image. Build it anywhere with BuildKit and run it like the
official image. Open port 7881 on TCP for calls, and port 7882 on UDP too when you can.

A build host with a time limit may need more than one try. The slow steps are cached one by one, so build again without
pushing in between, and it goes on from the last finished step.

After you merge a newer upstream release, set `FLUXER_VERSION` to that release and build again.

## Windows app

The app is called Fluxer Pointer. It has its own data folder, so it can sit next to the official app. It gets its updates
from the releases page that `FLUXER_RELEASES_URL` named when it was built.

1. Build the image from `windows/Dockerfile` and run `windows/build.sh` in it. It fills `/out`.
2. On Windows, run `pnpm install` in a checkout. Copy `/out/dist` to `fluxer_desktop/dist`, and each file in
   `/out/addons` to the folder with its name in `fluxer_desktop/node_modules/@fluxer`.
3. In `fluxer_desktop`, set `BUILD_CHANNEL=stable`, `FLUXER_OFFLINE=1`, `ELECTRON_ARCH=x64` and `BUILD_VERSION`, and run
   `electron-builder --config electron-builder.pointer.cjs --win --x64 --publish never`.

The installer is not signed, so Windows asks people to confirm it the first time.

### Release an update

Every release needs a version above the last one. Use the UTC time, such as `2026.1229.161000` for 29 December 2026 at
16:10:00, without leading zeros in the last part.

1. Build the installer as above.
2. Run `node deploy/pointer/windows/manifest.mjs <installer>`. It writes `latest.json` next to the installer.
3. Publish both files in one GitHub release. The tag must be `pointer-v` and the version, and the release must be the
   latest one: `gh release create pointer-v<version> <installer> latest.json --latest --target <pushed commit>`.

An installed app looks for a new release when it starts and about every 30 minutes, or every 2 hours while its window is
hidden. It downloads the installer in the background, checks its size and SHA-256, and then shows the update button. A
click installs it and opens the app again, after a question when a call is going on. Without a click, the update is
installed when the person quits the app.

The checksum comes from the same release as the installer, so it finds a damaged download, not a stolen account. Anyone
who can publish releases can run code on every computer with the app. Protect that account with two-factor sign-in.

To stop a bad release, publish the older code again under a higher version. Apps never go back to a lower version.
