// SPDX-License-Identifier: AGPL-3.0-or-later

export const STREAM_POINTER_TOPIC = 'fluxer.stream_pointer.v1';
export const STREAM_POINTER_MAX_PAYLOAD_BYTES = 512;
export const STREAM_POINTER_MAX_IDENTITY_LENGTH = 128;

export const StreamPointerOp = Object.freeze({
	HELLO: 0,
	ALLOW: 1,
	MOVE: 2,
	CLICK: 3,
	LEAVE: 4,
	BOX: 5,
} as const);

export type StreamPointerOp = (typeof StreamPointerOp)[keyof typeof StreamPointerOp];

export interface StreamPointerHelloMessage {
	readonly op: typeof StreamPointerOp.HELLO;
}

export interface StreamPointerAllowMessage {
	readonly op: typeof StreamPointerOp.ALLOW;
	readonly allowed: boolean;
}

export interface StreamPointerMoveMessage {
	readonly op: typeof StreamPointerOp.MOVE;
	readonly owner: string;
	readonly x: number;
	readonly y: number;
	readonly seq: number;
}

export interface StreamPointerClickMessage {
	readonly op: typeof StreamPointerOp.CLICK;
	readonly owner: string;
	readonly x: number;
	readonly y: number;
	readonly seq: number;
}

export interface StreamPointerLeaveMessage {
	readonly op: typeof StreamPointerOp.LEAVE;
	readonly owner: string;
	readonly seq: number;
}

export interface StreamPointerBoxMessage {
	readonly op: typeof StreamPointerOp.BOX;
	readonly owner: string;
	readonly startX: number;
	readonly startY: number;
	readonly x: number;
	readonly y: number;
	readonly done: boolean;
	readonly seq: number;
}

export type StreamPointerMessage =
	| StreamPointerHelloMessage
	| StreamPointerAllowMessage
	| StreamPointerMoveMessage
	| StreamPointerClickMessage
	| StreamPointerLeaveMessage
	| StreamPointerBoxMessage;

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', {fatal: true});
const COORDINATE_DECIMALS = 4;

export function clampStreamPointerCoordinate(value: number): number {
	if (!Number.isFinite(value)) return 0;
	if (value <= 0) return 0;
	if (value >= 1) return 1;
	return value;
}

function roundCoordinate(value: number): number {
	const scale = 10 ** COORDINATE_DECIMALS;
	return Math.round(clampStreamPointerCoordinate(value) * scale) / scale;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readIdentity(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	if (value.length === 0 || value.length > STREAM_POINTER_MAX_IDENTITY_LENGTH) return null;
	return value;
}

function readCoordinate(value: unknown): number | null {
	if (typeof value !== 'number' || !Number.isFinite(value)) return null;
	return clampStreamPointerCoordinate(value);
}

function readSeq(value: unknown): number | null {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
	return value;
}

export function encodeStreamPointerMessage(message: StreamPointerMessage): Uint8Array<ArrayBuffer> {
	switch (message.op) {
		case StreamPointerOp.HELLO:
			return TEXT_ENCODER.encode(JSON.stringify({op: message.op}));
		case StreamPointerOp.ALLOW:
			return TEXT_ENCODER.encode(JSON.stringify({op: message.op, allowed: message.allowed}));
		case StreamPointerOp.MOVE:
		case StreamPointerOp.CLICK:
			return TEXT_ENCODER.encode(
				JSON.stringify({
					op: message.op,
					owner: message.owner,
					x: roundCoordinate(message.x),
					y: roundCoordinate(message.y),
					seq: message.seq,
				}),
			);
		case StreamPointerOp.LEAVE:
			return TEXT_ENCODER.encode(JSON.stringify({op: message.op, owner: message.owner, seq: message.seq}));
		case StreamPointerOp.BOX:
			return TEXT_ENCODER.encode(
				JSON.stringify({
					op: message.op,
					owner: message.owner,
					startX: roundCoordinate(message.startX),
					startY: roundCoordinate(message.startY),
					x: roundCoordinate(message.x),
					y: roundCoordinate(message.y),
					done: message.done,
					seq: message.seq,
				}),
			);
	}
}

export function decodeStreamPointerMessage(payload: Uint8Array): StreamPointerMessage | null {
	if (payload.byteLength === 0 || payload.byteLength > STREAM_POINTER_MAX_PAYLOAD_BYTES) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(TEXT_DECODER.decode(payload));
	} catch {
		return null;
	}
	if (!isRecord(parsed)) return null;
	switch (parsed.op) {
		case StreamPointerOp.HELLO:
			return {op: StreamPointerOp.HELLO};
		case StreamPointerOp.ALLOW:
			if (typeof parsed.allowed !== 'boolean') return null;
			return {op: StreamPointerOp.ALLOW, allowed: parsed.allowed};
		case StreamPointerOp.MOVE:
		case StreamPointerOp.CLICK: {
			const owner = readIdentity(parsed.owner);
			const x = readCoordinate(parsed.x);
			const y = readCoordinate(parsed.y);
			const seq = readSeq(parsed.seq);
			if (owner === null || x === null || y === null || seq === null) return null;
			return {op: parsed.op, owner, x, y, seq};
		}
		case StreamPointerOp.LEAVE: {
			const owner = readIdentity(parsed.owner);
			const seq = readSeq(parsed.seq);
			if (owner === null || seq === null) return null;
			return {op: StreamPointerOp.LEAVE, owner, seq};
		}
		case StreamPointerOp.BOX: {
			const owner = readIdentity(parsed.owner);
			const startX = readCoordinate(parsed.startX);
			const startY = readCoordinate(parsed.startY);
			const x = readCoordinate(parsed.x);
			const y = readCoordinate(parsed.y);
			const seq = readSeq(parsed.seq);
			if (owner === null || startX === null || startY === null || x === null || y === null || seq === null) return null;
			if (typeof parsed.done !== 'boolean') return null;
			return {op: StreamPointerOp.BOX, owner, startX, startY, x, y, done: parsed.done, seq};
		}
		default:
			return null;
	}
}

export interface StreamPointerContentBox {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}

export interface StreamPointerContentBoxInput {
	readonly boxLeft: number;
	readonly boxTop: number;
	readonly boxWidth: number;
	readonly boxHeight: number;
	readonly mediaWidth: number;
	readonly mediaHeight: number;
	readonly objectFit: string;
}

export function resolveStreamPointerContentBox(input: StreamPointerContentBoxInput): StreamPointerContentBox | null {
	const {boxLeft, boxTop, boxWidth, boxHeight, mediaWidth, mediaHeight, objectFit} = input;
	if (!(boxWidth > 0) || !(boxHeight > 0) || !(mediaWidth > 0) || !(mediaHeight > 0)) return null;
	if (objectFit !== 'contain' && objectFit !== 'cover' && objectFit !== 'scale-down' && objectFit !== 'none') {
		return {left: boxLeft, top: boxTop, width: boxWidth, height: boxHeight};
	}
	const containScale = Math.min(boxWidth / mediaWidth, boxHeight / mediaHeight);
	const coverScale = Math.max(boxWidth / mediaWidth, boxHeight / mediaHeight);
	let scale = containScale;
	if (objectFit === 'cover') scale = coverScale;
	if (objectFit === 'none') scale = 1;
	if (objectFit === 'scale-down') scale = Math.min(1, containScale);
	const width = mediaWidth * scale;
	const height = mediaHeight * scale;
	return {
		left: boxLeft + (boxWidth - width) / 2,
		top: boxTop + (boxHeight - height) / 2,
		width,
		height,
	};
}

export function streamPointerHue(userId: string): number {
	let hash = 0;
	for (let index = 0; index < userId.length; index += 1) {
		hash = (hash * 31 + userId.charCodeAt(index)) >>> 0;
	}
	return hash % 360;
}
