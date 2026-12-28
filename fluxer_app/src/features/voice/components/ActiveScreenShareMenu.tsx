// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import {CheckboxItem} from '@app/features/ui/action_menu/ContextMenu';
import {ALLOW_VIEWER_POINTERS_DESCRIPTOR} from '@app/features/ui/action_menu/items/voice_participant_menu_data/shared';
import {MenuGroup} from '@app/features/ui/action_menu/MenuGroup';
import {MenuItem} from '@app/features/ui/action_menu/MenuItem';
import {
	canShowVoiceStreamPrivacyCode,
	openVoiceStreamPrivacyCodeFromMenu,
	ownVoiceStreamKey,
} from '@app/features/voice/commands/VoiceStreamPrivacyCodeCommands';
import {LazyStreamSettingsMenuContent} from '@app/features/voice/components/LazyVoiceComponents';
import type {ScreenSharePickerTab} from '@app/features/voice/components/modals/ScreenSharePickerModal';
import {PRIVACY_CODE_DESCRIPTOR} from '@app/features/voice/e2ee/DAVEVerificationMessages';
import {useStoreVersion} from '@app/features/voice/engine/Store';
import StreamPointers from '@app/features/voice/engine/StreamPointers';
import VoiceRuntime from '@app/features/voice/engine/VoiceRuntime';
import StreamPointerPrefs from '@app/features/voice/state/StreamPointerPrefs';
import type {DisplayShareEnvironment} from '@app/features/voice/utils/ScreenShareEnvironment';
import {isScreenShareRollbackIncompleteError} from '@app/features/voice/utils/ScreenShareRollbackIncompleteError';
import {handleScreenShareError} from '@app/features/voice/utils/ScreenShareUtils';
import type {StreamSettingsShareContext} from '@app/features/voice/utils/StreamSettingsUpdatePolicy';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {LockIcon, MonitorPlayIcon, StopCircleIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import type React from 'react';

const STOP_STREAMING_DESCRIPTOR = msg({
	message: 'Stop streaming',
	comment: 'Danger action that stops the active screen share.',
});
const CHANGE_STREAM_DESCRIPTOR = msg({
	message: 'Change stream',
	comment: 'Action that opens the source picker for the active screen share.',
});
const logger = new Logger('ActiveScreenShareMenu');

export interface ActiveScreenShareMenuProps {
	onClose: () => void;
	displayShareEnvironment: DisplayShareEnvironment;
	shareContext: StreamSettingsShareContext;
	shareContextResolved: boolean;
	iconClassName?: string;
	tail?: React.ReactNode;
}

export async function stopActiveScreenShare(): Promise<void> {
	await VoiceRuntime.engine?.setScreenShareEnabled(false);
}

function getSourceSwitcherTab(shareContext: StreamSettingsShareContext): ScreenSharePickerTab {
	if (shareContext === 'device') return 'devices';
	if (shareContext === 'app') return 'apps';
	return 'displays';
}

export async function changeActiveScreenShare(shareContext: StreamSettingsShareContext = 'display'): Promise<void> {
	const {openScreenShareSourceSwitcherModal} = await import(
		'@app/features/voice/components/modals/ScreenSharePickerModal'
	);
	await openScreenShareSourceSwitcherModal({initialTab: getSourceSwitcherTab(shareContext)});
}

const ActiveScreenSharePrivacyCodeItem = observer(function ActiveScreenSharePrivacyCodeItem({
	onClose,
	iconClassName,
}: Pick<ActiveScreenShareMenuProps, 'onClose' | 'iconClassName'>) {
	const {i18n} = useLingui();
	const stream = ownVoiceStreamKey();
	if (stream === null || !canShowVoiceStreamPrivacyCode()) {
		return null;
	}
	return (
		<MenuItem
			icon={<LockIcon weight="fill" className={iconClassName} data-flx="voice.active-screen-share-menu.lock-icon" />}
			onClick={() => openVoiceStreamPrivacyCodeFromMenu(stream, onClose)}
			data-flx="voice.active-screen-share-menu.privacy-code"
		>
			{i18n._(PRIVACY_CODE_DESCRIPTOR)}
		</MenuItem>
	);
});

const ActiveScreenShareViewerPointersItem = observer(function ActiveScreenShareViewerPointersItem() {
	const {i18n} = useLingui();
	useStoreVersion(StreamPointers);
	if (!StreamPointers.isAvailable()) return null;
	return (
		<CheckboxItem
			checked={StreamPointerPrefs.allowViewerPointers}
			onCheckedChange={StreamPointerPrefs.setAllowViewerPointers}
			data-flx="voice.active-screen-share-menu.allow-viewer-pointers"
		>
			{i18n._(ALLOW_VIEWER_POINTERS_DESCRIPTOR)}
		</CheckboxItem>
	);
});

export const ActiveScreenShareMenu: React.FC<ActiveScreenShareMenuProps> = ({
	onClose,
	displayShareEnvironment,
	shareContext,
	shareContextResolved,
	iconClassName,
	tail,
}) => {
	const {i18n} = useLingui();
	const isWeb = displayShareEnvironment === 'web';
	const openChangeStream = (nextShareContext: StreamSettingsShareContext) => {
		onClose();
		void changeActiveScreenShare(nextShareContext).catch((error) => {
			logger.error('Failed to change active screen share source', error);
		});
	};
	const handleChangeStream = () => openChangeStream(shareContext);
	return (
		<>
			<MenuGroup data-flx="voice.active-screen-share-menu.actions">
				<MenuItem
					icon={
						<StopCircleIcon
							weight="bold"
							className={iconClassName}
							data-flx="voice.active-screen-share-menu.stop-circle-icon"
						/>
					}
					danger
					onClick={() => {
						onClose();
						void stopActiveScreenShare().catch((error) => {
							if (isScreenShareRollbackIncompleteError(error)) handleScreenShareError(error);
							logger.error('Failed to stop active screen share', error);
						});
					}}
					data-flx="voice.active-screen-share-menu.stop"
				>
					{i18n._(STOP_STREAMING_DESCRIPTOR)}
				</MenuItem>
				<MenuItem
					icon={
						<MonitorPlayIcon
							weight="bold"
							className={iconClassName}
							data-flx="voice.active-screen-share-menu.monitor-play-icon"
						/>
					}
					onClick={handleChangeStream}
					data-flx="voice.active-screen-share-menu.change"
				>
					{i18n._(CHANGE_STREAM_DESCRIPTOR)}
				</MenuItem>
				<ActiveScreenSharePrivacyCodeItem
					onClose={onClose}
					iconClassName={iconClassName}
					data-flx="voice.active-screen-share-menu.active-screen-share-privacy-code-item"
				/>
				<ActiveScreenShareViewerPointersItem data-flx="voice.active-screen-share-menu.active-screen-share-viewer-pointers-item" />
				{!isWeb && (
					<LazyStreamSettingsMenuContent
						applyToLiveStream
						variant="compactLive"
						displayShareEnvironment={displayShareEnvironment}
						shareContext={shareContext}
						shareContextResolved={shareContextResolved}
						data-flx="voice.active-screen-share-menu.live-settings"
					/>
				)}
			</MenuGroup>
			{tail}
		</>
	);
};
