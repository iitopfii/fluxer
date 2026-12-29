// SPDX-License-Identifier: AGPL-3.0-or-later

import {isRecord} from '@fluxer/record_utils/src/RecordGuards';

export const STREAM_POINTER_OVERLAY_CHANNELS = Object.freeze({
	update: 'stream-pointer-overlay:update',
	frame: 'stream-pointer-overlay:frame',
	ready: 'stream-pointer-overlay:ready',
} as const);

export const STREAM_POINTER_OVERLAY_MAX_POINTERS = 64;
export const STREAM_POINTER_OVERLAY_MAX_CLICKS = 128;
export const STREAM_POINTER_OVERLAY_MAX_BOXES = 64;
export const STREAM_POINTER_OVERLAY_MAX_LABEL_LENGTH = 64;
const STREAM_POINTER_OVERLAY_MAX_ID_LENGTH = 128;
const STREAM_POINTER_OVERLAY_MAX_SOURCE_ID_LENGTH = 256;

export interface StreamPointerOverlayPointer {
	readonly id: string;
	readonly x: number;
	readonly y: number;
	readonly hue: number;
	readonly label: string;
}

export interface StreamPointerOverlayClick {
	readonly id: string;
	readonly x: number;
	readonly y: number;
	readonly hue: number;
}

export interface StreamPointerOverlayBox extends StreamPointerOverlayClick {
	readonly width: number;
	readonly height: number;
}

export interface StreamPointerOverlayFrame {
	readonly pointers: ReadonlyArray<StreamPointerOverlayPointer>;
	readonly clicks: ReadonlyArray<StreamPointerOverlayClick>;
	readonly boxes: ReadonlyArray<StreamPointerOverlayBox>;
	readonly reducedMotion: boolean;
}

export interface StreamPointerOverlayUpdate extends StreamPointerOverlayFrame {
	readonly sourceId: string;
}

function isFraction(value: unknown): value is number {
	return typeof value === 'number' && value >= 0 && value <= 1;
}

function isHue(value: unknown): value is number {
	return typeof value === 'number' && value >= 0 && value <= 360;
}

function isBoundedString(value: unknown, maxLength: number): value is string {
	return typeof value === 'string' && value.length <= maxLength;
}

function parseClick(value: unknown): StreamPointerOverlayClick | null {
	if (!isRecord(value)) return null;
	const {id, x, y, hue} = value;
	if (!isBoundedString(id, STREAM_POINTER_OVERLAY_MAX_ID_LENGTH)) return null;
	if (!isFraction(x) || !isFraction(y) || !isHue(hue)) return null;
	return {id, x, y, hue};
}

function parsePointer(value: unknown): StreamPointerOverlayPointer | null {
	const mark = parseClick(value);
	if (mark === null || !isRecord(value)) return null;
	if (!isBoundedString(value.label, STREAM_POINTER_OVERLAY_MAX_LABEL_LENGTH)) return null;
	return {...mark, label: value.label};
}

function parseBox(value: unknown): StreamPointerOverlayBox | null {
	const mark = parseClick(value);
	if (mark === null || !isRecord(value)) return null;
	const {width, height} = value;
	if (!isFraction(width) || !isFraction(height)) return null;
	return {...mark, width, height};
}

function parseList<T>(value: unknown, limit: number, parse: (entry: unknown) => T | null): Array<T> | null {
	if (!Array.isArray(value) || value.length > limit) return null;
	const parsed: Array<T> = [];
	for (const entry of value) {
		const item = parse(entry);
		if (item === null) return null;
		parsed.push(item);
	}
	return parsed;
}

export function parseStreamPointerOverlayUpdate(value: unknown): StreamPointerOverlayUpdate | null {
	if (!isRecord(value)) return null;
	const {sourceId, reducedMotion} = value;
	if (!isBoundedString(sourceId, STREAM_POINTER_OVERLAY_MAX_SOURCE_ID_LENGTH)) return null;
	const pointers = parseList(value.pointers, STREAM_POINTER_OVERLAY_MAX_POINTERS, parsePointer);
	const clicks = parseList(value.clicks, STREAM_POINTER_OVERLAY_MAX_CLICKS, parseClick);
	const boxes = parseList(value.boxes, STREAM_POINTER_OVERLAY_MAX_BOXES, parseBox);
	if (pointers === null || clicks === null || boxes === null) return null;
	return {sourceId, pointers, clicks, boxes, reducedMotion: reducedMotion === true};
}
