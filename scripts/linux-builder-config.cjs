/**
 * electron-builder config for the Linux AppImage.
 *
 * The same as package.json's "build", except which better-sqlite3 binary is
 * packaged: the shared list keeps only win32-x64 (the Windows build checks
 * that), the AppImage needs linux-x64 and only it. A platform-level "files"
 * list cannot do this: electron-builder then adds its default "**" and packs
 * the whole project folder (measured: a 992 MB Windows build).
 */
const pkg = require('../package.json');

const build = JSON.parse(JSON.stringify(pkg.build));
build.files = build.files
  .filter((f) => !f.startsWith('!node_modules/better-sqlite3/prebuilds/'))
  .concat([
    '!node_modules/better-sqlite3/prebuilds/{darwin-arm64,darwin-x64,linux-arm64,linuxmusl-arm64,linuxmusl-x64,win32-arm64,win32-x64}.node'
  ]);
build.directories = { output: 'release-linux' };

module.exports = build;
