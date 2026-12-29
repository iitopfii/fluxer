// SPDX-License-Identifier: AGPL-3.0-or-later

import {POINTER_RELEASES_URL} from '@electron/common/DesktopEdition';

export const IS_OFFLINE_BUILD = process.env.FLUXER_OFFLINE === '1';

export const HAS_DESKTOP_UPDATES = !IS_OFFLINE_BUILD || POINTER_RELEASES_URL !== null;
