// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	STREAM_POINTER_OVERLAY_CHANNELS,
	type StreamPointerOverlayBox,
	type StreamPointerOverlayClick,
	type StreamPointerOverlayFrame,
	type StreamPointerOverlayPointer,
} from '@fluxer/desktop_ipc/src/StreamPointerOverlayContract';
import {ipcRenderer} from 'electron';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const ARROW_PATH = 'M1 1l6 16 2.5-6.5L16 8z';

const pointers = new Map<string, HTMLElement>();
const clicks = new Map<string, HTMLElement>();
const boxes = new Map<string, HTMLElement>();

function markColor(mark: StreamPointerOverlayClick): string {
	return `hsl(${mark.hue} 80% 42%)`;
}

function placeMark(element: HTMLElement, mark: StreamPointerOverlayClick): void {
	element.style.left = `${mark.x * 100}%`;
	element.style.top = `${mark.y * 100}%`;
}

function createPointer(): HTMLElement {
	const element = document.createElement('div');
	element.className = 'pointer';
	const arrow = document.createElementNS(SVG_NAMESPACE, 'svg');
	arrow.setAttribute('viewBox', '0 0 20 20');
	const path = document.createElementNS(SVG_NAMESPACE, 'path');
	path.setAttribute('d', ARROW_PATH);
	path.setAttribute('stroke', '#fff');
	path.setAttribute('stroke-width', '1.25');
	path.setAttribute('stroke-linejoin', 'round');
	arrow.append(path);
	const label = document.createElement('span');
	label.className = 'label';
	label.dir = 'auto';
	element.append(arrow, label);
	return element;
}

function drawPointer(element: HTMLElement, pointer: StreamPointerOverlayPointer): void {
	const color = markColor(pointer);
	element.querySelector('path')?.setAttribute('fill', color);
	const label = element.querySelector<HTMLElement>('.label');
	if (label !== null) {
		label.style.backgroundColor = color;
		if (label.textContent !== pointer.label) label.textContent = pointer.label;
	}
	placeMark(element, pointer);
}

function createClick(): HTMLElement {
	const element = document.createElement('div');
	element.className = 'click';
	return element;
}

function drawClick(element: HTMLElement, click: StreamPointerOverlayClick): void {
	element.style.borderColor = markColor(click);
	placeMark(element, click);
}

function createBox(): HTMLElement {
	const element = document.createElement('div');
	element.className = 'box';
	return element;
}

function drawBox(element: HTMLElement, box: StreamPointerOverlayBox): void {
	element.style.color = markColor(box);
	element.style.width = `${box.width * 100}%`;
	element.style.height = `${box.height * 100}%`;
	placeMark(element, box);
}

function syncMarks<T extends StreamPointerOverlayClick>(
	elements: Map<string, HTMLElement>,
	marks: ReadonlyArray<T>,
	create: () => HTMLElement,
	draw: (element: HTMLElement, mark: T) => void,
): void {
	const present = new Set(marks.map((mark) => mark.id));
	for (const [id, element] of [...elements]) {
		if (present.has(id)) continue;
		element.remove();
		elements.delete(id);
	}
	for (const mark of marks) {
		const existing = elements.get(mark.id);
		const element = existing ?? create();
		draw(element, mark);
		if (existing !== undefined) continue;
		elements.set(mark.id, element);
		document.body.append(element);
	}
}

ipcRenderer.on(STREAM_POINTER_OVERLAY_CHANNELS.frame, (_event, frame: StreamPointerOverlayFrame) => {
	document.documentElement.classList.toggle('reduced-motion', frame.reducedMotion);
	syncMarks(boxes, frame.boxes, createBox, drawBox);
	syncMarks(clicks, frame.clicks, createClick, drawClick);
	syncMarks(pointers, frame.pointers, createPointer, drawPointer);
});

window.addEventListener('DOMContentLoaded', () => ipcRenderer.send(STREAM_POINTER_OVERLAY_CHANNELS.ready), {
	once: true,
});
