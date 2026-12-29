// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	parsePointerUpdateManifest,
	pointerInstallerUrl,
	pointerUpdateManifestUrl,
} from '@electron/main/PointerUpdateManifest';
import {describe, expect, it} from 'vitest';

const MANIFEST = {
	version: '2026.1229.160000',
	file: 'Fluxer-Pointer-Setup-2026.1229.160000.exe',
	size: 300_000_000,
	sha256: 'a'.repeat(64),
};

describe('pointer update manifest', () => {
	it('reads a manifest and builds the addresses of its release', () => {
		const manifest = parsePointerUpdateManifest({...MANIFEST, notes: 'ignored'});
		expect(manifest).toEqual(MANIFEST);
		expect(pointerUpdateManifestUrl('https://example.com/releases')).toBe(
			'https://example.com/releases/latest/download/latest.json',
		);
		expect(pointerInstallerUrl('https://example.com/releases', manifest)).toBe(
			'https://example.com/releases/download/pointer-v2026.1229.160000/Fluxer-Pointer-Setup-2026.1229.160000.exe',
		);
	});

	it.each([
		['a value that is not an object', null],
		['a version that is not semantic', {...MANIFEST, version: '../2026'}],
		['a file outside the release', {...MANIFEST, file: '../setup.exe'}],
		['a file that is not an installer', {...MANIFEST, file: 'setup.cmd'}],
		['an empty file', {...MANIFEST, size: 0}],
		['a missing checksum', {...MANIFEST, sha256: undefined}],
		['a short checksum', {...MANIFEST, sha256: 'abc'}],
	])('refuses %s', (_name, value) => {
		expect(() => parsePointerUpdateManifest(value)).toThrow();
	});
});
