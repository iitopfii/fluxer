# Viewer pointers for your own team

This fork lets viewers point on a shared screen. These files run it for a team.

## Server

`Dockerfile` puts this fork's web app on the official server image. Build it anywhere with BuildKit and run it like the
official image. Open port 7881 on TCP for calls, and port 7882 on UDP too when you can.

A build host with a time limit may need more than one try. The slow steps are cached one by one, so build again without
pushing in between, and it goes on from the last finished step.

After you merge a newer upstream release, set `FLUXER_VERSION` to that release and build again.

## Windows app

The app is called Fluxer Pointer. It has its own data folder, so it can sit next to the official app, and it has no
updates of its own. Build a new installer when the server changes.

1. Build the image from `windows/Dockerfile` and run `windows/build.sh` in it. It fills `/out`.
2. On Windows, run `pnpm install` in a checkout. Copy `/out/dist` to `fluxer_desktop/dist`, and each file in
   `/out/addons` to the folder with its name in `fluxer_desktop/node_modules/@fluxer`.
3. In `fluxer_desktop`, set `BUILD_CHANNEL=stable`, `FLUXER_OFFLINE=1`, `ELECTRON_ARCH=x64` and `BUILD_VERSION`, and run
   `electron-builder --config electron-builder.pointer.cjs --win --x64 --publish never`.

The installer is not signed, so Windows asks people to confirm it the first time.
