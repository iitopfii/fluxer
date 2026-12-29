// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writes the latest.json that installed apps read to find an update. Run it on a finished installer:
//   node manifest.mjs Fluxer-Pointer-Setup-2026.1229.161000.exe

import {createHash} from 'node:crypto';
import {createReadStream, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';

const installer = process.argv[2];
const match = /^Fluxer-Pointer-Setup-(\d+\.\d+\.\d+)\.exe$/u.exec(path.basename(installer ?? ''));
if (match === null) throw new Error('Give the path of a Fluxer-Pointer-Setup-<version>.exe');
const hash = createHash('sha256');
await pipeline(createReadStream(installer), hash);
const manifest = {
	version: match[1],
	file: path.basename(installer),
	size: statSync(installer).size,
	sha256: hash.digest('hex'),
};
const target = path.join(path.dirname(installer), 'latest.json');
writeFileSync(target, `${JSON.stringify(manifest, null, '\t')}\n`);
console.log(`${target}\n${JSON.stringify(manifest)}`);
