// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	parseStreamPointerOverlayUpdate,
	STREAM_POINTER_OVERLAY_MAX_BOXES,
	STREAM_POINTER_OVERLAY_MAX_CLICKS,
	STREAM_POINTER_OVERLAY_MAX_LABEL_LENGTH,
	STREAM_POINTER_OVERLAY_MAX_POINTERS,
} from '@fluxer/desktop_ipc/src/StreamPointerOverlayContract';
import {describe, expect, it} from 'vitest';

const POINTER = {id: 'viewer', x: 0.25, y: 1, hue: 120, label: 'Viewer'};
const CLICK = {id: 'viewer:1', x: 0, y: 0.5, hue: 120};
const BOX = {id: 'viewer', x: 0.1, y: 0.2, width: 0.5, height: 0.25, hue: 120};
const UPDATE = {sourceId: 'screen:0:0', pointers: [POINTER], clicks: [CLICK], boxes: [BOX], reducedMotion: false};

describe('parseStreamPointerOverlayUpdate', () => {
	it('keeps the known fields and drops the rest', () => {
		const value = {...UPDATE, extra: 1, pointers: [{...POINTER, html: '<b>'}]};
		expect(parseStreamPointerOverlayUpdate(value)).toEqual(UPDATE);
	});

	it.each([
		['no update', null],
		['a missing source', {...UPDATE, sourceId: undefined}],
		['a position outside the picture', {...UPDATE, pointers: [{...POINTER, x: 1.01}]}],
		['a position that is not a number', {...UPDATE, clicks: [{...CLICK, y: Number.NaN}]}],
		['a hue out of range', {...UPDATE, clicks: [{...CLICK, hue: 361}]}],
		[
			'a label that is too long',
			{...UPDATE, pointers: [{...POINTER, label: 'x'.repeat(STREAM_POINTER_OVERLAY_MAX_LABEL_LENGTH + 1)}]},
		],
		['a frame wider than the picture', {...UPDATE, boxes: [{...BOX, width: 1.5}]}],
		['a frame without a height', {...UPDATE, boxes: [{...BOX, height: undefined}]}],
		['too many frames', {...UPDATE, boxes: Array(STREAM_POINTER_OVERLAY_MAX_BOXES + 1).fill(BOX)}],
		['too many pointers', {...UPDATE, pointers: Array(STREAM_POINTER_OVERLAY_MAX_POINTERS + 1).fill(POINTER)}],
		['too many clicks', {...UPDATE, clicks: Array(STREAM_POINTER_OVERLAY_MAX_CLICKS + 1).fill(CLICK)}],
	])('rejects %s', (_name, value) => {
		expect(parseStreamPointerOverlayUpdate(value)).toBeNull();
	});
});
