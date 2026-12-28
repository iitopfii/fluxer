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
	const box = useStreamContentBox(rootRef, videoRef, mediaKey);
	const getSnapshot = useCallback(() => StreamPointers.getPointerSnapshot(owner), [owner]);
	const snapshot = useSyncExternalStore(StreamPointers.subscribeSnapshots, getSnapshot, getSnapshot);
	useEffect(() => {
		if (!active) return;
		return () => StreamPointers.leave();
	}, [active, owner]);
	const withPosition = (event: React.MouseEvent<HTMLDivElement>, run: (x: number, y: number) => void): void => {
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		run((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
	};
	const handleMove = (event: React.PointerEvent<HTMLDivElement>): void => {
		withPosition(event, (x, y) => StreamPointers.move(x, y));
	};
	const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
		event.stopPropagation();
		touchRef.current = event.pointerType === 'touch';
	};
	const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
		if (!touchRef.current) return;
		event.preventDefault();
		event.stopPropagation();
	};
	const handleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
		event.stopPropagation();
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
					onPointerLeave={active ? () => StreamPointers.leave() : undefined}
					onClick={active ? handleClick : undefined}
					onContextMenu={active ? handleContextMenu : undefined}
					data-flx="voice.voice-participant-tile.stream-pointer-overlay.surface"
				>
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
