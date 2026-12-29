// SPDX-License-Identifier: AGPL-3.0-or-later

export const IS_POINTER_EDITION = process.env.FLUXER_POINTER_EDITION === '1';

export const POINTER_RELEASES_URL = process.env.FLUXER_RELEASES_URL || null;

export const DEFAULT_INSTANCE_ENDPOINT = process.env.FLUXER_DEFAULT_INSTANCE || null;
