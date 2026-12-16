// electron-builder's config for the
// Grover desktop app. One `.app` on macOS; the Messages part (built by `build/messages/build.sh`
// into `dist/messages/Grover.app`) goes inside it at `Contents/Library/LoginItems/Grover.app`, in
// the mac target only. The Windows and Linux packages carry no login item, no core and no Node.
// Signing, notarization and the update feed build on this file's shape,
// and `packaging.rules.spec.ts` reads it. The fuses are set here already: the Messages
// part trusts any process signed as this app, so the app's binary must not run other code
// (`ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, `--inspect`).
//
// node-pty ships in the mac app. `dist/session-host.js` (each session's
// utilityProcess) requires it at run time (scripts/bundle.cjs keeps it external); its files are
// unpacked from the asar (a native module and the `spawn-helper` it executes can't run from inside
// one); both architectures' binaries (node-pty's darwin prebuilds, or `pnpm pty:rebuild --arch`)
// are in both halves of the universal build, so their paths are in `x64ArchFiles`; and the outer
// signing (scripts/sign-release.cjs) signs each, `spawn-helper` included, with the hardened runtime
// before the app, and notarizes them with it.
// This file is declarative only: nothing runs electron-builder today. The release app is assembled
// by scripts/release-app.cjs (dev-app.cjs copies node-pty, sign-release.cjs signs it), and
// packaging.rules.spec.ts reads this shape so the two stay the same. A Mac smoke of the built app
// is required before the alpha.
'use strict'

/** Where node-pty's files land in the mac app. */
const NODE_PTY = 'node_modules/node-pty'
const NODE_PTY_UNPACKED = `Contents/Resources/app.asar.unpacked/${NODE_PTY}`

module.exports = {
  appId: 'ai.trygrover.desktop',
  productName: 'Grover',
  directories: { output: 'dist/package', buildResources: 'build' },
  files: [
    'dist/main.js',
    'dist/preload.js',
    'dist/canvas-preload.js',
    'dist/session-host.js',
    'static/**',
    'package.json',
  ],
  protocols: [{ name: 'Grover', schemes: ['grover'] }],
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableCookieEncryption: true,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
  mac: {
    category: 'public.app-category.productivity',
    target: [
      { target: 'dmg', arch: ['universal'] },
      { target: 'zip', arch: ['universal'] },
    ],
    minimumSystemVersion: '14.0',
    // The Grover mark in Apple's rounded square (scripts/brand/sync.cjs writes it).
    icon: 'build/icon.icns',
    hardenedRuntime: true,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    // The browser part's Info.plist gets nothing about Messages, Apple Events or Contacts.
    extendInfo: { LSMinimumSystemVersion: '14.0' },
    // `extraFiles` lands under `Contents/` on macOS: the nested part, signed inside out by
    // build/messages/build.sh before electron-builder signs the outer app.
    extraFiles: [
      { from: 'dist/messages/Grover.app', to: 'Library/LoginItems/Grover.app' },
      // the app's check of who listens on the part's control
      // socket, a Node-API addon (native/listener-check/build.sh), signed with the app.
      { from: 'dist/native/listener-check.node', to: 'Resources/listener-check.node' },
    ],
    // The part is signed by build.sh with its own entitlements; the outer signing must not re-sign
    // it with the browser part's, and the universal merge must take its lipo'd files as they are.
    signIgnore: ['Contents/Library/LoginItems/'],
    x64ArchFiles: `{Contents/Library/LoginItems/**,Contents/Resources/listener-check.node,${NODE_PTY_UNPACKED}/**/*.node,${NODE_PTY_UNPACKED}/**/spawn-helper}`,
    // node-pty, unpacked beside the asar: its JavaScript, its native module and its
    // spawn-helper; not its sources or its Windows binaries.
    files: [
      `${NODE_PTY}/**`,
      `!${NODE_PTY}/{src,deps,third_party,scripts,typings}/**`,
      `!${NODE_PTY}/prebuilds/win32-*/**`,
    ],
    asarUnpack: [`${NODE_PTY}/**`],
  },
  win: { target: [{ target: 'nsis', arch: ['x64'] }] },
  linux: { target: [{ target: 'AppImage', arch: ['x64'] }], category: 'Network' },
}
