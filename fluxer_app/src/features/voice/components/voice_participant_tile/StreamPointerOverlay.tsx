// SPDX-License-Identifier: AGPL-3.0-or-later

import Users from '@app/features/user/state/Users';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import styles from '@app/features/voice/components/voice_participant_tile/StreamPointerOverlay.module.css';
import {
	resolveStreamPointerContentBox,
	type StreamPointerContentBox,
	streamPointerHue,
} from '@app/features/voice/engine/StreamPointerProtocol';
import StreamPointers from '@app/features/voice/engine/StreamPointers';
import {parseVoiceParticipantIdentity} from '@app/features/voice/utils/VoiceParticipantIdentity';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';

interface StreamPointerOverlayProps {
	owner: string;
	videoRef: React.RefObject<HTMLVideoElement | null>;
	mediaKey: string;
	guildId?: string | null;
	channelId?: string;
	active: boolean;
	'data-flx'?: string;
}

function sameBox(a: StreamPointerContentBox | null, b: StreamPointerContentBox | null): boolean {
	if (a === null || b === null) return a === b;
	return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

function useStreamContentBox(
	rootRef: React.RefObject<HTMLDivElement | null>,
	videoRef: React.RefObject<HTMLVideoElement | null>,
	mediaKey: string,
): StreamPointerContentBox | null {
	const [box, setBox] = useState<StreamPointerContentBox | null>(null);
	const mediaSizeRef = useRef({width: 0, height: 0});
	useLayoutEffect(() => {
		const root = rootRef.current;
		if (root === null) return;
		const video = videoRef.current;
		const measure = (): void => {
			if (video !== null && video.videoWidth > 0 && video.videoHeight > 0) {
				mediaSizeRef.current = {width: video.videoWidth, height: video.videoHeight};
			}
			const next = resolveStreamPointerContentBox({
				boxLeft: video?.offsetLeft ?? 0,
				boxTop: video?.offsetTop ?? 0,
				boxWidth: video?.offsetWidth ?? root.offsetWidth,
				boxHeight: video?.offsetHeight ?? root.offsetHeight,
				mediaWidth: mediaSizeRef.current.width,
				mediaHeight: mediaSizeRef.current.height,
				objectFit: video === null ? 'contain' : getComputedStyle(video).objectFit,
			});
			setBox((current) => (sameBox(current, next) ? current : next));
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(root);
		if (video !== null) observer.observe(video);
		video?.addEventListener('resize', measure);
		video?.addEventListener('loadedmetadata', measure);
		return () => {
			observer.disconnect();
			video?.removeEventListener('resize', measure);
			video?.removeEventListener('loadedmetadata', measure);
		};
	}, [rootRef, videoRef, mediaKey]);
	return box;
}

const BOX_MIN_DRAG_PX = 6;

interface DragState {
	readonly pointerId: number;
	readonly clientX: number;
	readonly clientY: number;
	readonly drawing: boolean;
}

function percent(value: number): string {
	return `${value * 100}%`;
}

function pointerColor(identity: string): string {
	return `hsl(${streamPointerHue(parseVoiceParticipantIdentity(identity).userId)} 80% 42%)`;
}

export const StreamPointerOverlay = observer(function StreamPointerOverlay({
	owner,
	videoRef,
	mediaKey,
	guildId,
	channelId,
	active,
	'data-flx': dataFlx,
}: StreamPointerOverlayProps) {
	const rootRef = useRef<HTMLDivElement | null>(null);
	const touchRef = useRef(false);
	const dragRef = useRef<DragState | null>(null);
	const skipClickRef = useRef(false);
	const box = useStreamContentBox(rootRef, videoRef, mediaKey);
	const getSnapshot = useCallback(() => StreamPointers.getPointerSnapshot(owner), [owner]);
	const snapshot = useSyncExternalStore(StreamPointers.subscribeSnapshots, getSnapshot, getSnapshot);
	useEffect(() => {
		if (!active) return;
		return () => {
			dragRef.current = null;
			StreamPointers.leave();
		};
	}, [active, owner]);
	const withPosition = (event: React.MouseEvent<HTMLDivElement>, run: (x: number, y: number) => void): void => {
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		run((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
	};
	const handleMove = (event: React.PointerEvent<HTMLDivElement>): void => {
		const drag = dragRef.current;
		if (drag === null || drag.pointerId !== event.pointerId) {
			withPosition(event, (x, y) => StreamPointers.move(x, y));
			return;
		}
		const distance = Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY);
		if (!drag.drawing && distance < BOX_MIN_DRAG_PX) return;
		if (!drag.drawing) dragRef.current = {...drag, drawing: true};
		const rect = event.currentTarget.getBoundingClientRect();
		withPosition(event, (x, y) => {
			const startX = (drag.clientX - rect.left) / rect.width;
			const startY = (drag.clientY - rect.top) / rect.height;
			StreamPointers.drawBox(startX, startY, x, y);
		});
	};
	const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
		event.stopPropagation();
		touchRef.current = event.pointerType === 'touch';
		skipClickRef.current = false;
		// A finger has no hover, so dragging it keeps moving the pointer.
		if (touchRef.current || event.button !== 0) return;
		const {pointerId, clientX, clientY} = event;
		dragRef.current = {pointerId, clientX, clientY, drawing: false};
		event.currentTarget.setPointerCapture(pointerId);
	};
	const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
		const drag = dragRef.current;
		if (drag === null || drag.pointerId !== event.pointerId) return;
		dragRef.current = null;
		if (!drag.drawing) return;
		skipClickRef.current = true;
		StreamPointers.finishBox();
	};
	const handlePointerCancel = (): void => {
		dragRef.current = null;
		StreamPointers.leave();
	};
	const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
		if (!touchRef.current) return;
		event.preventDefault();
		event.stopPropagation();
	};
	const handleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
		event.stopPropagation();
		if (skipClickRef.current) {
			skipClickRef.current = false;
			return;
		}
		withPosition(event, (x, y) => StreamPointers.click(x, y));
	};
	return (
		<div ref={rootRef} className={styles.root} data-flx={dataFlx}>
			{box !== null && (
				// biome-ignore lint/a11y/noStaticElementInteractions: a pointing surface has no keyboard equivalent
				// biome-ignore lint/a11y/useKeyWithClickEvents: a pointing surface has no keyboard equivalent
				<div
					className={clsx(styles.surface, active && styles.surfaceActive)}
					style={{left: box.left, top: box.top, width: box.width, height: box.height}}
					onPointerDown={active ? handlePointerDown : undefined}
					onPointerMove={active ? handleMove : undefined}
					onPointerUp={active ? handlePointerUp : undefined}
					onPointerCancel={active ? handlePointerCancel : undefined}
					onPointerLeave={active ? () => StreamPointers.leave() : undefined}
					onClick={active ? handleClick : undefined}
					onContextMenu={active ? handleContextMenu : undefined}
					data-flx="voice.voice-participant-tile.stream-pointer-overlay.surface"
				>
					{snapshot.boxes.map((box) => (
						<div
							key={box.identity}
							className={styles.box}
							style={{
								left: percent(Math.min(box.startX, box.x)),
								top: percent(Math.min(box.startY, box.y)),
								width: percent(Math.abs(box.x - box.startX)),
								height: percent(Math.abs(box.y - box.startY)),
								color: pointerColor(box.identity),
							}}
							data-flx="voice.voice-participant-tile.stream-pointer-overlay.box"
						/>
					))}
					{snapshot.clicks.map((click) => (
						<div
							key={click.id}
							className={styles.click}
							style={{left: percent(click.x), top: percent(click.y), borderColor: pointerColor(click.identity)}}
							data-flx="voice.voice-participant-tile.stream-pointer-overlay.click"
						/>
					))}
					{snapshot.pointers.map((pointer) => {
						const user = Users.getUser(parseVoiceParticipantIdentity(pointer.identity).userId);
						const color = pointerColor(pointer.identity);
						return (
							<div
								key={pointer.identity}
								className={styles.pointer}
								style={{left: percent(pointer.x), top: percent(pointer.y)}}
								data-flx="voice.voice-participant-tile.stream-pointer-overlay.pointer"
							>
								<svg
									viewBox="0 0 20 20"
									className={styles.arrow}
									aria-hidden="true"
									data-flx="voice.voice-participant-tile.stream-pointer-overlay.arrow"
								>
									<path
										d="M1 1l6 16 2.5-6.5L16 8z"
										fill={color}
										stroke="#fff"
										strokeWidth="1.25"
										strokeLinejoin="round"
										data-flx="voice.voice-participant-tile.stream-pointer-overlay.arrow-path"
									/>
								</svg>
								{user && (
									<span
										className={styles.label}
										style={{backgroundColor: color}}
										data-flx="voice.voice-participant-tile.stream-pointer-overlay.label"
									>
										{NicknameUtils.getNickname(user, guildId, channelId)}
									</span>
								)}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
});
