// SPDX-License-Identifier: AGPL-3.0-or-later

import {createRequire} from 'node:module';
import {createChildLogger} from '@electron/common/Logger';
import {installShellSession} from '@electron/main/AccountViewSession';
import {getDesktopDistributionPath} from '@electron/main/DesktopDistributionPath';
import {loadOptionalNativeAddon} from '@electron/main/NativeAddon';
import {
	parseStreamPointerOverlayUpdate,
	STREAM_POINTER_OVERLAY_CHANNELS,
	type StreamPointerOverlayFrame,
} from '@fluxer/desktop_ipc/src/StreamPointerOverlayContract';
import {BrowserWindow, session as electronSession, ipcMain, screen} from 'electron';

const log = createChildLogger('StreamPointerOverlay');
const requireModule = createRequire(import.meta.url);

const OVERLAY_PARTITION = 'fluxer-stream-pointer-overlay';
const OVERLAY_PRELOAD = 'stream-pointer-overlay.cjs';
const FOLLOW_WINDOW_INTERVAL_MS = 50;
const FOLLOW_SCREEN_INTERVAL_MS = 1_000;
const STALE_FRAME_MS = 8_000;
const IDLE_OVERLAY_MS = 60_000;
const MAX_SELECTED_SOURCES = 8;
const MAX_WINDOW_HANDLE = 0xffffffff;

const OVERLAY_DOCUMENT = `<!doctype html><html><head><meta charset="utf-8"><title></title><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;user-select:none;font-family:system-ui,sans-serif}
.pointer{position:absolute;display:flex;align-items:flex-start;width:0;height:0;transition:left 60ms linear,top 60ms linear}
.pointer svg{flex-shrink:0;width:24px;height:24px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))}
.label{flex-shrink:0;max-width:200px;margin-top:20px;padding:1px 7px;overflow:hidden;border-radius:6px;color:#fff;font-size:13px;font-weight:600;line-height:1.4;text-overflow:ellipsis;white-space:nowrap}
.label:empty{display:none}
.click{position:absolute;box-sizing:border-box;width:48px;height:48px;margin:-24px 0 0 -24px;border:4px solid;border-radius:50%;animation:click 700ms ease-out forwards}
.box{position:absolute;box-sizing:border-box;border:4px solid currentColor;border-radius:4px;box-shadow:0 0 0 1px #fff,inset 0 0 0 1px #fff}
.box::before{position:absolute;inset:0;background-color:currentColor;content:'';opacity:.12}
@keyframes click{from{opacity:1;transform:scale(.2)}to{opacity:0;transform:scale(1.4)}}
.reduced-motion .pointer{transition:none}
.reduced-motion .click{animation:none}
</style></head><body></body></html>`;

interface WindowFrameBounds {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly maximized: boolean;
}

interface WinShellModule {
	getWindowFrameBounds?: ((handle: number) => WindowFrameBounds | null) | null;
	isWindowExcludedFromCapture?: ((handle: number) => boolean) | null;
	loadError?: Error | null;
}

interface SelectedSource {
	readonly id: string;
	readonly displayId: string;
	readonly captureInset: Electron.Point;
}

interface ActiveOverlay {
	readonly window: BrowserWindow;
	readonly owner: Electron.WebContents;
	readonly source: SelectedSource;
	readonly onOwnerDestroyed: () => void;
	frame: StreamPointerOverlayFrame;
	ready: boolean;
	followTimer: NodeJS.Timeout | null;
	expiryTimer: NodeJS.Timeout | null;
}

const loadWinShellModule = loadOptionalNativeAddon<WinShellModule>({
	platform: 'win32',
	load: () => requireModule('@fluxer/win-shell'),
	logger: log,
	level: 'warn',
	unavailableMessage: 'Failed to load @fluxer/win-shell; viewer pointers are not drawn on the desktop',
});

const selectedSources = new Map<number, Array<SelectedSource>>();
let active: ActiveOverlay | null = null;
let handlersRegistered = false;
let capturesOverlay = false;

function supportsOverlay(): boolean {
	return process.platform === 'win32' && !capturesOverlay;
}

function isExcludedFromCapture(window: BrowserWindow): boolean {
	const handle = window.getNativeWindowHandle().readUInt32LE(0);
	return loadWinShellModule()?.isWindowExcludedFromCapture?.(handle) === true;
}

function parseWindowHandle(sourceId: string): number | null {
	const match = /^window:([0-9]+):[0-9]+$/.exec(sourceId);
	if (match === null) return null;
	const handle = Number(match[1]);
	return handle > 0 && handle <= MAX_WINDOW_HANDLE ? handle : null;
}

function resolveScreenBounds(source: SelectedSource): Electron.Rectangle | null {
	const displays = screen.getAllDisplays();
	const match = displays.find((display) => String(display.id) === source.displayId);
	if (match !== undefined) return match.bounds;
	return source.displayId === '' && displays.length === 1 ? displays[0].bounds : null;
}

function intersectBounds(a: Electron.Rectangle, b: Electron.Rectangle): Electron.Rectangle | null {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const width = Math.min(a.x + a.width, b.x + b.width) - x;
	const height = Math.min(a.y + a.height, b.y + b.height) - y;
	return width > 0 && height > 0 ? {x, y, width, height} : null;
}

function readWindowFrame(sourceId: string): {frame: Electron.Rectangle; visible: Electron.Rectangle} | null {
	const handle = parseWindowHandle(sourceId);
	if (handle === null) return null;
	const bounds = loadWinShellModule()?.getWindowFrameBounds?.(handle) ?? null;
	if (bounds === null || bounds.width <= 0 || bounds.height <= 0) return null;
	const {x, y, width, height, maximized} = bounds;
	const frame = screen.screenToDipRect(null, {x, y, width, height});
	const visible = maximized ? intersectBounds(frame, screen.getDisplayMatching(frame).workArea) : frame;
	return visible === null ? null : {frame, visible};
}

function findOwnWindow(sourceId: string): BrowserWindow | undefined {
	return BrowserWindow.getAllWindows().find((window) => window.getMediaSourceId() === sourceId);
}

// A maximized window reaches past the edge of its screen, and Windows leaves that part out of the picture. It
// measures the part once, when the capture starts, and keeps that offset if the window is maximized or restored later.
function measureCaptureInset(sourceId: string): Electron.Point {
	try {
		const bounds = findOwnWindow(sourceId) === undefined ? readWindowFrame(sourceId) : null;
		if (bounds !== null) return {x: bounds.visible.x - bounds.frame.x, y: bounds.visible.y - bounds.frame.y};
	} catch (error) {
		log.warn('Failed to measure the shared window', {sourceId, error});
	}
	return {x: 0, y: 0};
}

// Chromium captures only the page area of the app's own windows, and the whole frame of any other window.
function resolveWindowBounds({id, captureInset}: SelectedSource): Electron.Rectangle | null {
	const ownWindow = findOwnWindow(id);
	if (ownWindow !== undefined) {
		return ownWindow.isVisible() && !ownWindow.isMinimized() ? ownWindow.getContentBounds() : null;
	}
	const bounds = readWindowFrame(id);
	if (bounds === null) return null;
	const {frame, visible} = bounds;
	return {x: frame.x + captureInset.x, y: frame.y + captureInset.y, width: visible.width, height: visible.height};
}

function resolveSourceBounds(source: SelectedSource): Electron.Rectangle | null {
	return source.id.startsWith('screen:') ? resolveScreenBounds(source) : resolveWindowBounds(source);
}

function sameBounds(a: Electron.Rectangle, b: Electron.Rectangle): boolean {
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function createOverlayWindow(source: SelectedSource, {x, y}: Electron.Rectangle): BrowserWindow {
	const session = electronSession.fromPartition(OVERLAY_PARTITION);
	installShellSession(session, false);
	const window = new BrowserWindow({
		x,
		y,
		width: 1,
		height: 1,
		title: '',
		frame: false,
		thickFrame: false,
		roundedCorners: false,
		resizable: false,
		movable: false,
		minimizable: false,
		maximizable: false,
		fullscreenable: false,
		focusable: false,
		skipTaskbar: true,
		transparent: true,
		hasShadow: false,
		show: false,
		backgroundColor: '#00000000',
		webPreferences: {
			session,
			preload: getDesktopDistributionPath('preload', OVERLAY_PRELOAD),
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			spellcheck: false,
			backgroundThrottling: false,
		},
	});
	// Windows refuses to exclude a transparent window from capture once it has loaded a page or lets the
	// mouse through, and Electron does not report that. Protect and show it first, while it is still empty.
	window.setContentProtection(true);
	window.showInactive();
	if (source.id.startsWith('screen:')) window.setAlwaysOnTop(true, 'screen-saver', 1);
	window.setIgnoreMouseEvents(true);
	window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
	window.webContents.on('will-navigate', (event) => event.preventDefault());
	return window;
}

function hasMarks(frame: StreamPointerOverlayFrame): boolean {
	return frame.pointers.length > 0 || frame.clicks.length > 0 || frame.boxes.length > 0;
}

function stopFollowing(overlay: ActiveOverlay): void {
	if (overlay.followTimer !== null) clearInterval(overlay.followTimer);
	overlay.followTimer = null;
}

function placeOverlay(overlay: ActiveOverlay): void {
	const {window, source} = overlay;
	if (window.isDestroyed()) return;
	if (!isExcludedFromCapture(window)) {
		capturesOverlay = true;
		log.warn('Windows does not hide the pointer overlay from capture, leaving it off');
		destroyOverlay('visible-to-capture');
		return;
	}
	const bounds = resolveSourceBounds(source);
	if (bounds === null) {
		if (window.isVisible()) window.hide();
		return;
	}
	if (!sameBounds(window.getBounds(), bounds)) {
		window.setBounds(bounds);
		if (!sameBounds(window.getBounds(), bounds)) window.setBounds(bounds);
	}
	if (!window.isVisible()) window.showInactive();
	if (source.id.startsWith('window:')) window.moveAbove(source.id);
}

function followSource(overlay: ActiveOverlay): void {
	try {
		placeOverlay(overlay);
	} catch (error) {
		log.warn('Failed to place the pointer overlay', {sourceId: overlay.source.id, error});
		destroyOverlay('place-failed');
	}
}

function renderOverlay(overlay: ActiveOverlay): void {
	if (!overlay.ready || overlay.window.isDestroyed()) return;
	overlay.window.webContents.send(STREAM_POINTER_OVERLAY_CHANNELS.frame, overlay.frame);
	if (!hasMarks(overlay.frame)) {
		stopFollowing(overlay);
		if (overlay.window.isVisible()) overlay.window.hide();
		return;
	}
	if (overlay.followTimer !== null) return;
	const interval = overlay.source.id.startsWith('window:') ? FOLLOW_WINDOW_INTERVAL_MS : FOLLOW_SCREEN_INTERVAL_MS;
	overlay.followTimer = setInterval(() => followSource(overlay), interval);
	followSource(overlay);
}

function destroyOverlay(reason: string): void {
	const overlay = active;
	if (overlay === null) return;
	active = null;
	stopFollowing(overlay);
	if (overlay.expiryTimer !== null) clearTimeout(overlay.expiryTimer);
	overlay.owner.removeListener('destroyed', overlay.onOwnerDestroyed);
	if (!overlay.window.isDestroyed()) overlay.window.destroy();
	log.info('Closed the pointer overlay', {reason, sourceId: overlay.source.id});
}

function openOverlay(
	owner: Electron.WebContents,
	source: SelectedSource,
	frame: StreamPointerOverlayFrame,
): ActiveOverlay | null {
	const bounds = resolveSourceBounds(source);
	if (bounds === null) return null;
	const window = createOverlayWindow(source, bounds);
	const overlay: ActiveOverlay = {
		window,
		owner,
		source,
		onOwnerDestroyed: () => {
			if (active === overlay) destroyOverlay('owner-destroyed');
		},
		frame,
		ready: false,
		followTimer: null,
		expiryTimer: null,
	};
	active = overlay;
	owner.once('destroyed', overlay.onOwnerDestroyed);
	window.once('closed', () => {
		if (active === overlay) destroyOverlay('window-closed');
	});
	window.webContents.on('render-process-gone', () => {
		if (active === overlay) destroyOverlay('render-process-gone');
	});
	void window
		.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_DOCUMENT)}`)
		.catch((error: unknown) => {
			log.warn('Failed to load the pointer overlay', {error});
			if (active === overlay) destroyOverlay('load-failed');
		});
	log.info('Opened the pointer overlay', {sourceId: source.id, bounds});
	return overlay;
}

function handleUpdate(owner: Electron.WebContents, value: unknown): void {
	if (value === null) {
		if (active?.owner === owner) destroyOverlay('share-ended');
		return;
	}
	if (!supportsOverlay() || owner.isDestroyed()) return;
	const update = parseStreamPointerOverlayUpdate(value);
	if (update === null) {
		log.warn('Ignored a malformed pointer overlay update');
		return;
	}
	const source = selectedSources.get(owner.id)?.find((entry) => entry.id === update.sourceId);
	if (active !== null && (active.owner !== owner || active.source !== source)) destroyOverlay('source-changed');
	if (source === undefined) return;
	const {pointers, clicks, boxes, reducedMotion} = update;
	const frame: StreamPointerOverlayFrame = {pointers, clicks, boxes, reducedMotion};
	if (active === null && !hasMarks(frame)) return;
	const overlay = active ?? openOverlay(owner, source, frame);
	if (overlay === null) return;
	overlay.frame = frame;
	if (overlay.expiryTimer !== null) clearTimeout(overlay.expiryTimer);
	overlay.expiryTimer = setTimeout(
		() => {
			if (active === overlay) destroyOverlay('no-updates');
		},
		hasMarks(frame) ? STALE_FRAME_MS : IDLE_OVERLAY_MS,
	);
	renderOverlay(overlay);
}

export function rememberSelectedDisplaySource(
	owner: Electron.WebContents,
	source: Electron.DesktopCapturerSource,
): void {
	if (!supportsOverlay() || owner.isDestroyed()) return;
	const ownerId = owner.id;
	const previous = selectedSources.get(ownerId);
	if (previous === undefined) owner.once('destroyed', () => selectedSources.delete(ownerId));
	const kept = (previous ?? []).filter((entry) => entry.id !== source.id).slice(1 - MAX_SELECTED_SOURCES);
	const captureInset = measureCaptureInset(source.id);
	selectedSources.set(ownerId, [...kept, {id: source.id, displayId: source.display_id, captureInset}]);
}

export function registerStreamPointerOverlayHandlers(): void {
	if (handlersRegistered) return;
	handlersRegistered = true;
	ipcMain.on(STREAM_POINTER_OVERLAY_CHANNELS.update, (event, value: unknown) => handleUpdate(event.sender, value));
	ipcMain.on(STREAM_POINTER_OVERLAY_CHANNELS.ready, (event) => {
		const overlay = active;
		if (overlay === null || overlay.window.isDestroyed() || overlay.window.webContents !== event.sender) return;
		overlay.ready = true;
		renderOverlay(overlay);
	});
}
