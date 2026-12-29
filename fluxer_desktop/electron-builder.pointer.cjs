// SPDX-License-Identifier: AGPL-3.0-or-later

const base = require('./electron-builder.config.cjs');

module.exports = {
	...base,
	appId: 'Fluxer.Fluxer.Pointer',
	productName: 'Fluxer Pointer',
	artifactName: 'Fluxer-Pointer-Setup-${version}.${ext}',
	extraMetadata: {...base.extraMetadata, name: 'fluxer_desktop_pointer'},
	win: {...base.win, target: [{target: 'nsis', arch: ['x64']}]},
	nsis: {
		oneClick: true,
		perMachine: false,
		shortcutName: 'Fluxer Pointer',
		deleteAppDataOnUninstall: false,
		differentialPackage: false,
	},
	publish: null,
};
