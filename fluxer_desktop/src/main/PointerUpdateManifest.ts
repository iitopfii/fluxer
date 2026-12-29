// SPDX-License-Identifier: AGPL-3.0-or-later

import {parseModuleVersion} from '@electron/main/ModuleVersion';
import {isRecord} from '@fluxer/record_utils/src/RecordGuards';

const INSTALLER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.exe$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const INSTALLER_MAX_BYTES = 1024 * 1024 * 1024;

export interface PointerUpdateManifest {
	readonly version: string;
	readonly file: string;
	readonly size: number;
	readonly sha256: string;
}

export function parsePointerUpdateManifest(value: unknown): PointerUpdateManifest {
	if (!isRecord(value)) throw new Error('The update manifest is not an object');
	const {version, file, size, sha256} = value;
	if (typeof version !== 'string') throw new Error('The update manifest has no version');
	parseModuleVersion(version, 'The update manifest version');
	if (typeof file !== 'string' || !INSTALLER_NAME_PATTERN.test(file)) {
		throw new Error('The update manifest has no usable installer name');
	}
	if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > INSTALLER_MAX_BYTES) {
		throw new Error('The update manifest has no usable installer size');
	}
	if (typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)) {
		throw new Error('The update manifest has no usable checksum');
	}
	return {version, file, size, sha256};
}

export function pointerUpdateManifestUrl(releasesUrl: string): string {
	return `${releasesUrl}/latest/download/latest.json`;
}

export function pointerInstallerUrl(releasesUrl: string, manifest: PointerUpdateManifest): string {
	return `${releasesUrl}/download/pointer-v${manifest.version}/${manifest.file}`;
}
