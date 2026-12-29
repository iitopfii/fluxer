// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import {safeReaction} from '@app/features/platform/utils/SafeReaction';
import {type Participant, type Room, RoomEvent, Track, type TrackPublication} from '@app/features/voice/call/CallModel';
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

const logger = new Logger('StreamPointers');

export const STREAM_POINTER_SEND_INTERVAL_MS = 40;
export const STREAM_POINTER_KEEPALIVE_MS = 2_000;
export const STREAM_POINTER_EXPIRY_MS = 6_000;
export const STREAM_POINTER_CLICK_MS = 700;
export const STREAM_POINTER_BOX_MS = 5_000;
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

export interface StreamPointerBox {
	readonly identity: string;
	readonly startX: number;
	readonly startY: number;
	readonly x: number;
	readonly y: number;
	readonly done: boolean;
	readonly seq: number;
	readonly updatedAt: number;
}

export interface StreamPointerSnapshot {
	readonly pointers: ReadonlyArray<StreamPointer>;
	readonly clicks: ReadonlyArray<StreamPointerClick>;
	readonly boxes: ReadonlyArray<StreamPointerBox>;
}

const EMPTY_SNAPSHOT: StreamPointerSnapshot = {pointers: [], clicks: [], boxes: []};

interface PointerPosition {
	readonly x: number;
	readonly y: number;
}

interface PointerBox extends PointerPosition {
	readonly startX: number;
	readonly startY: number;
	readonly done: boolean;
	readonly seq: number;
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
	private boxTimers = new Set<ReturnType<typeof setTimeout>>();
	private expiryTimer: ReturnType<typeof setInterval> | null = null;
	private sendTimer: ReturnType<typeof setTimeout> | null = null;
	private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
	private announceTimer: ReturnType<typeof setInterval> | null = null;
	private unpublishTimer: ReturnType<typeof setTimeout> | null = null;
	private lastSentAt = 0;
	private position: PointerPosition | null = null;
	private boxStart: PointerPosition | null = null;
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
			for (const owner of [...this.snapshots.keys()]) {
				this.removePointer(owner, participant.identity);
				this.removeBox(owner, participant.identity);
			}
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
		for (const timer of this.boxTimers) clearTimeout(timer);
		this.boxTimers.clear();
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

	drawBox(startX: number, startY: number, x: number, y: number): void {
		if (this.room === null || this.pointingOwner === null) return;
		this.boxStart = {x: clampStreamPointerCoordinate(startX), y: clampStreamPointerCoordinate(startY)};
		this.move(x, y);
		this.putLocalBox(false);
	}

	finishBox(): void {
		if (this.room === null || this.pointingOwner === null || this.boxStart === null) return;
		if (this.sendTimer !== null) clearTimeout(this.sendTimer);
		this.sendTimer = null;
		this.putLocalBox(true);
		this.sendPosition(true);
		this.boxStart = null;
	}

	click(x: number, y: number): void {
		const room = this.room;
		const owner = this.pointingOwner;
		if (room === null || owner === null) return;
		const position = {x: clampStreamPointerCoordinate(x), y: clampStreamPointerCoordinate(y)};
		this.seq += 1;
		this.removeBox(owner, room.localParticipant.identity);
		this.addClick(owner, room.localParticipant.identity, position);
		void this.send(room, {op: StreamPointerOp.CLICK, owner, ...position, seq: this.seq}, true);
	}

	leave(): void {
		const hadPosition = this.position !== null;
		if (this.boxStart !== null && this.room !== null && this.pointingOwner !== null) {
			this.removeBox(this.pointingOwner, this.room.localParticipant.identity);
		}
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
				this.removeBox(message.owner, sender);
				this.addClick(message.owner, sender, message);
				return;
			case StreamPointerOp.LEAVE:
				if (!this.advanceSeq(sender, message.seq)) return;
				this.removePointer(message.owner, sender);
				this.removeBox(message.owner, sender, true);
				return;
			case StreamPointerOp.BOX: {
				if (!this.acceptsPointer(room, message.owner, sender)) return;
				const isNewest = this.advanceSeq(sender, message.seq);
				if (isNewest) this.putPointer(message.owner, sender, message);
				// The final frame is sent reliably, so a later lossy move can arrive before it.
				if (isNewest || message.done) this.putBox(message.owner, sender, message);
				return;
			}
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
			const boxes = snapshot.boxes.filter((box) => box.done || box.updatedAt >= oldest);
			remaining += pointers.length + boxes.length;
			if (pointers.length !== snapshot.pointers.length || boxes.length !== snapshot.boxes.length) {
				this.putSnapshot(owner, {...snapshot, pointers, boxes});
			}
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

	private putLocalBox(done: boolean): void {
		const {room, pointingOwner, boxStart, position} = this;
		if (room === null || pointingOwner === null || boxStart === null || position === null) return;
		const box = {startX: boxStart.x, startY: boxStart.y, ...position, done, seq: this.seq};
		this.putBox(pointingOwner, room.localParticipant.identity, box);
	}

	private putBox(owner: string, identity: string, {startX, startY, x, y, done, seq}: PointerBox): void {
		const snapshot = this.getPointerSnapshot(owner);
		if (snapshot.boxes.some((entry) => entry.identity === identity && entry.seq > seq)) return;
		const box: StreamPointerBox = {identity, startX, startY, x, y, done, seq, updatedAt: Date.now()};
		const others = snapshot.boxes.filter((entry) => entry.identity !== identity);
		this.putSnapshot(owner, {...snapshot, boxes: [...others, box]});
		if (!done) return;
		const timer = setTimeout(() => {
			this.boxTimers.delete(timer);
			const current = this.getPointerSnapshot(owner);
			if (!current.boxes.includes(box)) return;
			this.putSnapshot(owner, {...current, boxes: current.boxes.filter((entry) => entry !== box)});
		}, STREAM_POINTER_BOX_MS);
		this.boxTimers.add(timer);
	}

	private removeBox(owner: string, identity: string, onlyUnfinished = false): void {
		const snapshot = this.getPointerSnapshot(owner);
		const boxes = snapshot.boxes.filter((box) => box.identity !== identity || (onlyUnfinished && box.done));
		if (boxes.length !== snapshot.boxes.length) this.putSnapshot(owner, {...snapshot, boxes});
	}

	private clearOwner(owner: string): void {
		if (this.snapshots.delete(owner)) this.notifySnapshots();
	}

	private putSnapshot(owner: string, snapshot: StreamPointerSnapshot): void {
		if (snapshot.pointers.length === 0 && snapshot.clicks.length === 0 && snapshot.boxes.length === 0) {
			this.snapshots.delete(owner);
		} else {
			this.snapshots.set(owner, snapshot);
		}
		this.notifySnapshots();
	}

	private notifySnapshots(): void {
		for (const listener of [...this.snapshotListeners]) listener();
	}

	private sendPosition(boxDone = false): void {
		if (this.room === null || this.pointingOwner === null || this.position === null) return;
		this.lastSentAt = Date.now();
		this.seq += 1;
		if (this.boxStart !== null) {
			if (!boxDone) this.putLocalBox(false);
			const {x: startX, y: startY} = this.boxStart;
			const box = {startX, startY, ...this.position, done: boxDone};
			void this.send(this.room, {op: StreamPointerOp.BOX, owner: this.pointingOwner, ...box, seq: this.seq}, boxDone);
			return;
		}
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
		this.boxStart = null;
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
