// SPDX-License-Identifier: AGPL-3.0-or-later

import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import type {ReadableStream} from 'node:stream/web';
import {errorMessage} from '@electron/common/ErrorMessage';
import {createChildLogger} from '@electron/common/Logger';
import {isPortableMode} from '@electron/common/UserDataPath';
import {
	armDesktopUpdate,
	checkDesktopUpdateNow,
	type DesktopUpdateCheck,
	publishDesktopUpdateCheck,
} from '@electron/main/DesktopUpdateGate';
import {armDesktopUpdatePoll, stopDesktopUpdatePoll} from '@electron/main/DesktopUpdatePoll';
import {moduleNetworkFetch} from '@electron/main/ModuleNetworkFetch';
import {compareShellVersions} from '@electron/main/ModuleVersion';
import {
	type PointerUpdateManifest,
	parsePointerUpdateManifest,
	pointerInstallerUrl,
	pointerUpdateManifestUrl,
} from '@electron/main/PointerUpdateManifest';
import {clearShellApplyAttempt, readShellApplyAttempt, recordShellApplyAttempt} from '@electron/main/UpdaterApplyState';
import {app, BrowserWindow} from 'electron';

const logger = createChildLogger('PointerUpdate');

const CHECK_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 60 * 60_000;
const BOOT_STATE_FLUSH_TIMEOUT_MS = 1500;
const POLL_PLAN = Object.freeze({
	intervalMs: 30 * 60_000,
	hiddenIntervalMs: 2 * 60 * 60_000,
	jitterRatio: 0.15,
});
const NOTHING_READY: DesktopUpdateCheck = Object.freeze({shellReady: false, modulesReady: false});
const UPDATE_READY: DesktopUpdateCheck = Object.freeze({shellReady: true, modulesReady: false});

interface StagedInstaller {
	readonly manifest: PointerUpdateManifest;
	readonly file: string;
}

let staged: StagedInstaller | null = null;
let installing = false;
let sessionEnding = false;

function downloadDirectory(): string {
	return path.join(app.getPath('userData'), 'pointer-update');
}

async function matchesManifest(file: string, manifest: PointerUpdateManifest): Promise<boolean> {
	try {
		if ((await fs.promises.stat(file)).size !== manifest.size) return false;
		const hash = createHash('sha256');
		await pipeline(fs.createReadStream(file), hash);
		return hash.digest('hex') === manifest.sha256;
	} catch {
		return false;
	}
}

async function fetchManifest(releasesUrl: string): Promise<PointerUpdateManifest | null> {
	const response = await moduleNetworkFetch(pointerUpdateManifestUrl(releasesUrl), {
		headers: {Accept: 'application/json'},
		signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
	});
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`The update check failed: ${response.status}`);
	return parsePointerUpdateManifest(await response.json());
}

async function downloadInstaller(releasesUrl: string, manifest: PointerUpdateManifest): Promise<string> {
	const directory = downloadDirectory();
	const file = path.join(directory, manifest.file);
	if (await matchesManifest(file, manifest)) return file;
	await fs.promises.rm(directory, {recursive: true, force: true});
	await fs.promises.mkdir(directory, {recursive: true});
	const response = await moduleNetworkFetch(pointerInstallerUrl(releasesUrl, manifest), {
		signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
	});
	if (!response.ok || response.body === null) throw new Error(`The update download failed: ${response.status}`);
	const partial = `${file}.part`;
	let received = 0;
	const limit = new Transform({
		transform(chunk: Buffer, _encoding, done) {
			received += chunk.byteLength;
			done(received > manifest.size ? new Error('The update is larger than its manifest says') : null, chunk);
		},
	});
	await pipeline(Readable.fromWeb(response.body as ReadableStream), limit, fs.createWriteStream(partial));
	if (!(await matchesManifest(partial, manifest))) {
		await fs.promises.rm(partial, {force: true});
		throw new Error('The downloaded update does not match its checksum');
	}
	await fs.promises.rename(partial, file);
	return file;
}

async function check(releasesUrl: string): Promise<DesktopUpdateCheck> {
	const manifest = await fetchManifest(releasesUrl);
	if (manifest === null || compareShellVersions(manifest.version, app.getVersion()) <= 0) {
		staged = null;
		clearShellApplyAttempt();
		await fs.promises.rm(downloadDirectory(), {recursive: true, force: true}).catch(() => undefined);
		return NOTHING_READY;
	}
	if (staged?.manifest.sha256 !== manifest.sha256) {
		logger.info('Downloading an update', {version: manifest.version});
		staged = {manifest, file: await downloadInstaller(releasesUrl, manifest)};
		logger.info('The update is ready', {version: manifest.version});
	}
	return UPDATE_READY;
}

function launchInstaller(file: string, restart: boolean): ReturnType<typeof spawn> {
	const child = spawn(file, ['--updated', '/S', ...(restart ? ['--force-run'] : [])], {
		detached: true,
		stdio: 'ignore',
	});
	child.unref();
	return child;
}

async function start(): Promise<void> {
	const update = staged;
	if (update === null || installing) return;
	const [{getAccountViewRegistry}, {requestBootStateFlush}, {getAppContents}] = await Promise.all([
		import('@electron/main/AccountViewRegistry'),
		import('@electron/main/BootState'),
		import('@electron/main/Window'),
	]);
	const registry = getAccountViewRegistry();
	if ((await registry?.confirmRestartEndingCall('update')) === false) return;
	try {
		if (!(await matchesManifest(update.file, update.manifest))) throw new Error('The downloaded update has changed');
		if (registry !== null) await registry.flushBootStateAll(BOOT_STATE_FLUSH_TIMEOUT_MS);
		else await requestBootStateFlush(getAppContents(), BOOT_STATE_FLUSH_TIMEOUT_MS);
		installing = true;
		recordShellApplyAttempt(update.manifest.version);
		const child = launchInstaller(update.file, true);
		await new Promise<void>((resolve, reject) => {
			child.once('spawn', resolve);
			child.once('error', reject);
		});
	} catch (error) {
		installing = false;
		staged = null;
		publishDesktopUpdateCheck(NOTHING_READY);
		const {reportDesktopUpdateFailure} = await import('@electron/main/DesktopUpdatePrompt');
		void reportDesktopUpdateFailure({reason: 'install-failed', detail: errorMessage(error)});
		return;
	}
	logger.info('Installing the update, the app restarts now', {version: update.manifest.version});
	app.quit();
}

function installOnQuit(): void {
	const update = staged;
	if (update === null || installing || sessionEnding) return;
	if (readShellApplyAttempt()?.version === update.manifest.version) return;
	installing = true;
	recordShellApplyAttempt(update.manifest.version);
	launchInstaller(update.file, false).once('error', () => undefined);
	logger.info('Installing the update while the app quits', {version: update.manifest.version});
}

export function armPointerUpdate(releasesUrl: string, isWindowShown: () => boolean): void {
	if (!app.isPackaged || isPortableMode()) return;
	const watchSession = (window: BrowserWindow): void => {
		window.on('session-end', () => {
			sessionEnding = true;
		});
		window.on('query-session-end', () => {
			sessionEnding = true;
		});
	};
	for (const window of BrowserWindow.getAllWindows()) watchSession(window);
	app.on('browser-window-created', (_event, window) => watchSession(window));
	armDesktopUpdate({check: () => check(releasesUrl), start});
	armDesktopUpdatePoll({plan: POLL_PLAN, check: () => checkDesktopUpdateNow(), isWindowShown, logger});
	app.once('before-quit', stopDesktopUpdatePoll);
	app.once('will-quit', installOnQuit);
}
