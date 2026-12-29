// SPDX-License-Identifier: AGPL-3.0-or-later

import {safeReaction} from '@app/features/platform/utils/SafeReaction';
import {getElectronAPI} from '@app/features/ui/utils/NativeUtils';
import Users from '@app/features/user/state/Users';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import type {Room} from '@app/features/voice/call/CallModel';
import {streamPointerHue} from '@app/features/voice/engine/StreamPointerProtocol';
import StreamPointers, {type StreamPointerSnapshot} from '@app/features/voice/engine/StreamPointers';
import ActiveScreenShareSource from '@app/features/voice/state/ActiveScreenShareSource';
import StreamPointerPrefs from '@app/features/voice/state/StreamPointerPrefs';
import {parseVoiceParticipantIdentity} from '@app/features/voice/utils/VoiceParticipantIdentity';
import {
	STREAM_POINTER_OVERLAY_MAX_BOXES,
	STREAM_POINTER_OVERLAY_MAX_CLICKS,
	STREAM_POINTER_OVERLAY_MAX_LABEL_LENGTH,
	STREAM_POINTER_OVERLAY_MAX_POINTERS,
	type StreamPointerOverlayUpdate,
} from '@fluxer/desktop_ipc/src/StreamPointerOverlayContract';

interface StreamPointerDesktopOverlayContext {
	readonly guildId: string | null;
	readonly channelId: string;
}

function pointerHue(identity: string): number {
	return streamPointerHue(parseVoiceParticipantIdentity(identity).userId);
}

function pointerLabel(identity: string, context: StreamPointerDesktopOverlayContext): string {
	const user = Users.getUser(parseVoiceParticipantIdentity(identity).userId);
	if (!user) return '';
	return NicknameUtils.getNickname(user, context.guildId, context.channelId).slice(
		0,
		STREAM_POINTER_OVERLAY_MAX_LABEL_LENGTH,
	);
}

function toOverlayUpdate(
	sourceId: string,
	snapshot: StreamPointerSnapshot,
	context: StreamPointerDesktopOverlayContext,
): StreamPointerOverlayUpdate {
	return {
		sourceId,
		pointers: snapshot.pointers.slice(0, STREAM_POINTER_OVERLAY_MAX_POINTERS).map(({identity, x, y}) => ({
			id: identity,
			x,
			y,
			hue: pointerHue(identity),
			label: pointerLabel(identity, context),
		})),
		clicks: snapshot.clicks.slice(-STREAM_POINTER_OVERLAY_MAX_CLICKS).map(({id, identity, x, y}) => ({
			id: String(id),
			x,
			y,
			hue: pointerHue(identity),
		})),
		boxes: snapshot.boxes.slice(-STREAM_POINTER_OVERLAY_MAX_BOXES).map(({identity, startX, startY, x, y}) => ({
			id: identity,
			x: Math.min(startX, x),
			y: Math.min(startY, y),
			width: Math.abs(x - startX),
			height: Math.abs(y - startY),
			hue: pointerHue(identity),
		})),
		reducedMotion: document.documentElement.classList.contains('reduced-motion'),
	};
}

let disposeBinding: (() => void) | null = null;

export function disposeStreamPointerDesktopOverlay(): void {
	disposeBinding?.();
	disposeBinding = null;
}

export function bindStreamPointerDesktopOverlay(room: Room, context: StreamPointerDesktopOverlayContext): void {
	disposeStreamPointerDesktopOverlay();
	const electronApi = getElectronAPI();
	if (!electronApi?.updateStreamPointerOverlay) return;
	let sentSnapshot: StreamPointerSnapshot | null = null;
	let sentSourceId: string | null = null;
	const push = (): void => {
		const sharing = StreamPointers.isAvailable() && StreamPointerPrefs.allowViewerPointers;
		const sourceId = sharing ? ActiveScreenShareSource.getSourceId() : null;
		if (sourceId === null) {
			if (sentSourceId !== null) electronApi.updateStreamPointerOverlay?.(null);
			sentSourceId = null;
			sentSnapshot = null;
			return;
		}
		const snapshot = StreamPointers.getPointerSnapshot(room.localParticipant.identity);
		if (snapshot === sentSnapshot && sourceId === sentSourceId) return;
		sentSnapshot = snapshot;
		sentSourceId = sourceId;
		electronApi.updateStreamPointerOverlay?.(toOverlayUpdate(sourceId, snapshot, context));
	};
	const unsubscribe = StreamPointers.subscribeSnapshots(push);
	const disposeReaction = safeReaction(
		() => [StreamPointerPrefs.allowViewerPointers, ActiveScreenShareSource.getSourceId()] as const,
		push,
	);
	push();
	disposeBinding = () => {
		unsubscribe();
		disposeReaction();
		if (sentSourceId !== null) electronApi.updateStreamPointerOverlay?.(null);
		sentSourceId = null;
	};
}
