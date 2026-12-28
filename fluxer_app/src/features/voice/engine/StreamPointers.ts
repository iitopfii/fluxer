// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import {safeReaction} from '@app/features/platform/utils/SafeReaction';
import {confirmedCallRoomEngine} from '@app/features/voice/engine/fluxer_voice/FluxerVoiceCapture';
import {Store} from '@app/features/voice/engine/Store';
import {
	clampStreamPointerCoordinate,
	decodeStreamPointerMessage,
	encodeStreamPointerMessage,
	STREAM_POINTER_TOPIC,
	type StreamPointerMessage,
	StreamPointerOp,
} from '@app/features/voice/engine/StreamPointerProtocol';
import StreamPointerPrefs from '@app/features/voice/state/StreamPointerPrefs';
import type {Participant, Room, TrackPublication} from 'livekit-client';
import {RoomEvent, Track} from 'livekit-client';

const logger = new Logger('StreamPointers');

export const STREAM_POINTER_SEND_INTERVAL_MS = 40;
export const STREAM_POINTER_KEEPALIVE_MS = 2_000;
export const STREAM_POINTER_EXPIRY_MS = 6_000;
export const STREAM_POINTER_CLICK_MS = 700;
export const STREAM_POINTER_ANNOUNCE_INTERVAL_MS = 10_000;
export const STREAM_POINTER_UNPUBLISH_GRACE_MS = 4_000;
const STREAM_POINTER_MAX_CLICKS = 5;

export interface StreamPointer {
	readonly identity: string;
	readonly x: number;
	readonly y: number;
	readonly updatedAt: number;
}

export interface StreamPointerClick {
	readonly id: number;
	readonly identity: string;
	readonly x: number;
	readonly y: number;
}

export interface StreamPointerSnapshot {
	readonly pointers: ReadonlyArray<StreamPointer>;
	readonly clicks: ReadonlyArray<StreamPointerClick>;
}

const EMPTY_SNAPSHOT: StreamPointerSnapshot = {pointers: [], clicks: []};

interface PointerPosition {
	readonly x: number;
	readonly y: number;
}

class StreamPointers extends Store {
	private room: Room | null = null;
	private bindDisposer: (() => void) | null = null;
	private allowedOwners = new Set<string>();
	private pointingOwner: string | null = null;
	private snapshots = new Map<string, StreamPointerSnapshot>();
	private lastSeqByIdentity = new Map<string, number>();
	private snapshotListeners = new Set<() => void>();
	private clickTimers = new Set<ReturnType<typeof setTimeout>>();
	private expiryTimer: ReturnType<typeof setInterval> | null = null;
	private sendTimer: ReturnType<typeof setTimeout> | null = null;
	private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
	private announceTimer: ReturnType<typeof setInterval> | null = null;
	private unpublishTimer: ReturnType<typeof setTimeout> | null = null;
	private lastSentAt = 0;
	private position: PointerPosition | null = null;
	private seq = 0;
	private nextClickId = 0;

	bind(room: Room): void {
		this.dispose();
		this.room = room;
		const onDataReceived = (
			payload: Uint8Array,
			participant: Participant | undefined,
			_kind: unknown,
			topic?: string,
		): void => {
			if (topic !== STREAM_POINTER_TOPIC || !participant) return;
			const message = decodeStreamPointerMessage(payload);
			if (message !== null) this.handleMessage(room, participant.identity, message);
		};
		const onParticipantDisconnected = (participant: Participant): void => {
			this.setOwnerAllowed(participant.identity, false);
			this.lastSeqByIdentity.delete(participant.identity);
			for (const owner of [...this.snapshots.keys()]) this.removePointer(owner, participant.identity);
		};
		const onParticipantActive = (participant: Participant): void => {
			if (this.isLocalAllowed(room)) this.sendAllowed(room, participant.identity);
		};
		const onLocalTrackPublished = (publication: TrackPublication): void => {
			if (publication.source === Track.Source.ScreenShare) this.announceAllowed(room);
		};
		const onLocalTrackUnpublished = (publication: TrackPublication): void => {
			if (publication.source !== Track.Source.ScreenShare) return;
			this.clearUnpublishTimer();
			this.unpublishTimer = setTimeout(() => this.announceAllowed(room), STREAM_POINTER_UNPUBLISH_GRACE_MS);
		};
		const onReconnected = (): void => {
			this.announceAllowed(room);
			void this.send(room, {op: StreamPointerOp.HELLO}, true);
		};
		room.on(RoomEvent.DataReceived, onDataReceived);
		room.on(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
		room.on(RoomEvent.ParticipantActive, onParticipantActive);
		room.on(RoomEvent.LocalTrackPublished, onLocalTrackPublished);
		room.on(RoomEvent.LocalTrackUnpublished, onLocalTrackUnpublished);
		room.on(RoomEvent.Reconnected, onReconnected);
		const disposePrefReaction = safeReaction(
			() => StreamPointerPrefs.allowViewerPointers,
			() => this.announceAllowed(room),
		);
		this.bindDisposer = () => {
			disposePrefReaction();
			room.off(RoomEvent.DataReceived, onDataReceived);
			room.off(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
			room.off(RoomEvent.ParticipantActive, onParticipantActive);
			room.off(RoomEvent.LocalTrackPublished, onLocalTrackPublished);
			room.off(RoomEvent.LocalTrackUnpublished, onLocalTrackUnpublished);
			room.off(RoomEvent.Reconnected, onReconnected);
		};
		this.announceTimer = setInterval(() => {
			if (this.isLocalAllowed(room)) this.sendAllowed(room);
		}, STREAM_POINTER_ANNOUNCE_INTERVAL_MS);
		onReconnected();
	}

	release(room: Room): void {
		if (this.room === room) this.dispose();
	}

	dispose(): void {
		this.bindDisposer?.();
		this.bindDisposer = null;
		this.clearSending();
		this.clearUnpublishTimer();
		if (this.announceTimer !== null) clearInterval(this.announceTimer);
		this.announceTimer = null;
		for (const timer of this.clickTimers) clearTimeout(timer);
		this.clickTimers.clear();
		if (this.expiryTimer !== null) clearInterval(this.expiryTimer);
		this.expiryTimer = null;
		this.room = null;
		this.pointingOwner = null;
		this.allowedOwners.clear();
		this.snapshots.clear();
		this.lastSeqByIdentity.clear();
		this.notifySnapshots();
		this.emitChange();
	}

	isAvailable(): boolean {
		return this.room !== null && confirmedCallRoomEngine()?.engine !== 'fluxerVoice';
	}

	canPointAt(owner: string): boolean {
		const room = this.room;
		if (room === null || !this.allowedOwners.has(owner)) return false;
		return room.localParticipant.permissions?.canPublishData !== false;
	}

	isPointingAt(owner: string): boolean {
		return this.pointingOwner === owner;
	}

	setPointingAt(owner: string, pointing: boolean): void {
		if (pointing) {
			if (this.pointingOwner === owner || !this.canPointAt(owner)) return;
			this.leave();
			this.pointingOwner = owner;
		} else {
			if (this.pointingOwner !== owner) return;
			this.leave();
			this.pointingOwner = null;
		}
		this.emitChange();
	}

	move(x: number, y: number): void {
		if (this.room === null || this.pointingOwner === null) return;
		this.position = {x: clampStreamPointerCoordinate(x), y: clampStreamPointerCoordinate(y)};
		this.keepaliveTimer ??= setInterval(() => this.sendPosition(), STREAM_POINTER_KEEPALIVE_MS);
		if (this.sendTimer !== null) return;
		const wait = STREAM_POINTER_SEND_INTERVAL_MS - (Date.now() - this.lastSentAt);
		if (wait <= 0) {
			this.sendPosition();
			return;
		}
		this.sendTimer = setTimeout(
			() => {
				this.sendTimer = null;
				this.sendPosition();
			},
			Math.min(wait, STREAM_POINTER_SEND_INTERVAL_MS),
		);
	}

	click(x: number, y: number): void {
		const room = this.room;
		const owner = this.pointingOwner;
		if (room === null || owner === null) return;
		const position = {x: clampStreamPointerCoordinate(x), y: clampStreamPointerCoordinate(y)};
		this.seq += 1;
		this.addClick(owner, room.localParticipant.identity, position);
		void this.send(room, {op: StreamPointerOp.CLICK, owner, ...position, seq: this.seq}, true);
	}

	leave(): void {
		const hadPosition = this.position !== null;
		this.clearSending();
		if (!hadPosition || this.room === null || this.pointingOwner === null) return;
		this.seq += 1;
		void this.send(this.room, {op: StreamPointerOp.LEAVE, owner: this.pointingOwner, seq: this.seq}, true);
	}

	subscribeSnapshots = (listener: () => void): (() => void) => {
		this.snapshotListeners.add(listener);
		return () => {
			this.snapshotListeners.delete(listener);
		};
	};

	getPointerSnapshot(owner: string): StreamPointerSnapshot {
		return this.snapshots.get(owner) ?? EMPTY_SNAPSHOT;
	}

	private isLocalAllowed(room: Room): boolean {
		return (
			StreamPointerPrefs.allowViewerPointers &&
			room.localParticipant.getTrackPublication(Track.Source.ScreenShare) !== undefined
		);
	}

	private announceAllowed(room: Room): void {
		if (this.room !== room) return;
		this.clearUnpublishTimer();
		const allowed = this.isLocalAllowed(room);
		const owner = room.localParticipant.identity;
		if (!allowed) this.clearOwner(owner);
		void this.send(room, {op: StreamPointerOp.ALLOW, allowed}, true);
	}

	private sendAllowed(room: Room, destinationIdentity?: string): void {
		void this.send(room, {op: StreamPointerOp.ALLOW, allowed: true}, true, destinationIdentity);
	}

	private clearUnpublishTimer(): void {
		if (this.unpublishTimer !== null) clearTimeout(this.unpublishTimer);
		this.unpublishTimer = null;
	}

	private handleMessage(room: Room, sender: string, message: StreamPointerMessage): void {
		if (this.room !== room) return;
		switch (message.op) {
			case StreamPointerOp.HELLO:
				if (this.isLocalAllowed(room)) this.sendAllowed(room, sender);
				return;
			case StreamPointerOp.ALLOW:
				this.setOwnerAllowed(sender, message.allowed);
				return;
			case StreamPointerOp.MOVE:
				if (!this.acceptsPointer(room, message.owner, sender) || !this.advanceSeq(sender, message.seq)) return;
				this.putPointer(message.owner, sender, message);
				return;
			case StreamPointerOp.CLICK:
				if (!this.acceptsPointer(room, message.owner, sender)) return;
				if (this.advanceSeq(sender, message.seq) && this.hasPointer(message.owner, sender)) {
					this.putPointer(message.owner, sender, message);
				}
				this.addClick(message.owner, sender, message);
				return;
			case StreamPointerOp.LEAVE:
				if (this.advanceSeq(sender, message.seq)) this.removePointer(message.owner, sender);
				return;
		}
	}

	private acceptsPointer(room: Room, owner: string, sender: string): boolean {
		if (owner === sender) return false;
		if (owner === room.localParticipant.identity) return this.isLocalAllowed(room);
		return this.allowedOwners.has(owner);
	}

	private advanceSeq(sender: string, seq: number): boolean {
		if (seq <= (this.lastSeqByIdentity.get(sender) ?? -1)) return false;
		this.lastSeqByIdentity.set(sender, seq);
		return true;
	}

	private setOwnerAllowed(owner: string, allowed: boolean): void {
		if (this.allowedOwners.has(owner) === allowed) return;
		if (allowed) {
			this.allowedOwners.add(owner);
		} else {
			this.allowedOwners.delete(owner);
			if (this.pointingOwner === owner) {
				this.clearSending();
				this.pointingOwner = null;
			}
			this.clearOwner(owner);
		}
		this.emitChange();
	}

	private hasPointer(owner: string, identity: string): boolean {
		return this.getPointerSnapshot(owner).pointers.some((pointer) => pointer.identity === identity);
	}

	private putPointer(owner: string, identity: string, position: PointerPosition): void {
		const snapshot = this.getPointerSnapshot(owner);
		const previous = snapshot.pointers.find((pointer) => pointer.identity === identity);
		const next: StreamPointer = {identity, x: position.x, y: position.y, updatedAt: Date.now()};
		const pointers =
			previous === undefined
				? [...snapshot.pointers, next]
				: snapshot.pointers.map((pointer) => (pointer === previous ? next : pointer));
		this.putSnapshot(owner, {...snapshot, pointers});
		this.expiryTimer ??= setInterval(() => this.expirePointers(), STREAM_POINTER_KEEPALIVE_MS);
	}

	private removePointer(owner: string, identity: string): void {
		if (!this.hasPointer(owner, identity)) return;
		const snapshot = this.getPointerSnapshot(owner);
		this.putSnapshot(owner, {
			...snapshot,
			pointers: snapshot.pointers.filter((pointer) => pointer.identity !== identity),
		});
	}

	private expirePointers(): void {
		const oldest = Date.now() - STREAM_POINTER_EXPIRY_MS;
		let remaining = 0;
		for (const [owner, snapshot] of [...this.snapshots]) {
			const pointers = snapshot.pointers.filter((pointer) => pointer.updatedAt >= oldest);
			remaining += pointers.length;
			if (pointers.length !== snapshot.pointers.length) this.putSnapshot(owner, {...snapshot, pointers});
		}
		if (remaining > 0 || this.expiryTimer === null) return;
		clearInterval(this.expiryTimer);
		this.expiryTimer = null;
	}

	private addClick(owner: string, identity: string, position: PointerPosition): void {
		this.nextClickId += 1;
		const click: StreamPointerClick = {id: this.nextClickId, identity, x: position.x, y: position.y};
		const snapshot = this.getPointerSnapshot(owner);
		const own = snapshot.clicks.filter((entry) => entry.identity === identity).slice(1 - STREAM_POINTER_MAX_CLICKS);
		const others = snapshot.clicks.filter((entry) => entry.identity !== identity);
		this.putSnapshot(owner, {...snapshot, clicks: [...others, ...own, click]});
		const timer = setTimeout(() => {
			this.clickTimers.delete(timer);
			const current = this.getPointerSnapshot(owner);
			if (!current.clicks.includes(click)) return;
			this.putSnapshot(owner, {...current, clicks: current.clicks.filter((entry) => entry !== click)});
		}, STREAM_POINTER_CLICK_MS);
		this.clickTimers.add(timer);
	}

	private clearOwner(owner: string): void {
		if (this.snapshots.delete(owner)) this.notifySnapshots();
	}

	private putSnapshot(owner: string, snapshot: StreamPointerSnapshot): void {
		if (snapshot.pointers.length === 0 && snapshot.clicks.length === 0) {
			this.snapshots.delete(owner);
		} else {
			this.snapshots.set(owner, snapshot);
		}
		this.notifySnapshots();
	}

	private notifySnapshots(): void {
		for (const listener of [...this.snapshotListeners]) listener();
	}

	private sendPosition(): void {
		if (this.room === null || this.pointingOwner === null || this.position === null) return;
		this.lastSentAt = Date.now();
		this.seq += 1;
		void this.send(
			this.room,
			{op: StreamPointerOp.MOVE, owner: this.pointingOwner, ...this.position, seq: this.seq},
			false,
		);
	}

	private clearSending(): void {
		if (this.sendTimer !== null) clearTimeout(this.sendTimer);
		if (this.keepaliveTimer !== null) clearInterval(this.keepaliveTimer);
		this.sendTimer = null;
		this.keepaliveTimer = null;
		this.position = null;
	}

	private async send(
		room: Room,
		message: StreamPointerMessage,
		reliable: boolean,
		destinationIdentity?: string,
	): Promise<void> {
		try {
			await room.localParticipant.publishData(encodeStreamPointerMessage(message), {
				reliable,
				topic: STREAM_POINTER_TOPIC,
				...(destinationIdentity ? {destinationIdentities: [destinationIdentity]} : {}),
			});
		} catch (error) {
			logger.debug('Failed to publish stream pointer message', {error, op: message.op});
		}
	}
}

export default new StreamPointers();
